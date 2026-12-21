import { createHash, randomBytes } from "node:crypto";
import type { Agent, Treasury } from "@prisma/client";
import type { NextRequest } from "next/server";
import { isValidAccountAddress } from "@/domain/address";
import { DomainError } from "@/domain/errors";
import { parsePositiveStroops } from "@/domain/money";
import type { AgentDTO, AgentProfileDTO, AgentsPageData, PreparedActionDTO } from "@/lib/dto";
import { explorerTxUrl, getConfig } from "../config";
import { prisma } from "../db";
import { AppError, conflict, forbidden, notFound, unauthorized } from "../http";
import { enforceRateLimit } from "../rate-limit";
import { readAgentState } from "../stellar/reads";
import { scAddress, scBool, scI128 } from "../stellar/encoding";
import {
  prepareAction,
  type RemoveAgentPayload,
  type SetAgentPayload,
} from "./action-service";
import { readChainStateSafe, requireTreasury, toTreasuryDTO } from "./treasury-service";

export const AGENT_API_KEY_PREFIX = "kd_";

export function hashApiKey(rawKey: string): string {
  return createHash("sha256").update(rawKey, "utf8").digest("hex");
}

export function generateApiKey(): { rawKey: string; apiKeyHash: string } {
  const rawKey = `${AGENT_API_KEY_PREFIX}${randomBytes(32).toString("hex")}`;
  return { rawKey, apiKeyHash: hashApiKey(rawKey) };
}

export function toAgentDTO(agent: Agent, onchain: AgentDTO["onchain"] = null): AgentDTO {
  return {
    id: agent.id,
    name: agent.name,
    stellarAddress: agent.stellarAddress,
    status: agent.status as AgentDTO["status"],
    perTxLimitStroops: agent.perTxLimit,
    dailyLimitStroops: agent.dailyLimit,
    canExecute: agent.canExecute,
    lastUsedAt: agent.lastUsedAt?.toISOString() ?? null,
    activatedAt: agent.activatedAt?.toISOString() ?? null,
    revokedAt: agent.revokedAt?.toISOString() ?? null,
    txHash: agent.txHash,
    createdAt: agent.createdAt.toISOString(),
    explorerUrl: agent.txHash ? explorerTxUrl(agent.txHash) : null,
    onchain,
  };
}

interface ValidatedAgentFields {
  name: string;
  stellarAddress: string;
  perTxLimit: bigint;
  dailyLimit: bigint;
  canExecute: boolean;
}

function validateAgentName(nameInput: string): string {
  const name = nameInput.trim();
  if (name.length === 0 || name.length > 60) {
    throw new DomainError("AGENT_NAME", "Agent names must be 1–60 characters.");
  }
  return name;
}

function validateAgentLimits(perTxLimit: bigint, dailyLimit: bigint): void {
  if (perTxLimit <= 0n || dailyLimit <= 0n) {
    throw new DomainError("AGENT_LIMITS", "Agent limits must be greater than zero.");
  }
  if (dailyLimit < perTxLimit) {
    throw new DomainError(
      "AGENT_LIMITS",
      "The agent's daily limit must be at least its per-transaction limit.",
    );
  }
}

function validateAgentFields(input: {
  name: string;
  stellarAddress: string;
  perTxLimit: string;
  dailyLimit: string;
  canExecute: boolean;
}): ValidatedAgentFields {
  const name = validateAgentName(input.name);
  const stellarAddress = input.stellarAddress.trim();
  if (!isValidAccountAddress(stellarAddress)) {
    throw new DomainError("INVALID_ADDRESS", "Enter the agent's Stellar account address (G...).");
  }
  const perTxLimit = parsePositiveStroops(input.perTxLimit);
  const dailyLimit = parsePositiveStroops(input.dailyLimit);
  validateAgentLimits(perTxLimit, dailyLimit);
  return { name, stellarAddress, perTxLimit, dailyLimit, canExecute: input.canExecute };
}

export async function getAgentsPageData(ownerAddress: string): Promise<AgentsPageData> {
  const treasury = await prisma.treasury.findUnique({ where: { ownerAddress } });
  if (!treasury) {
    return { agents: [], chainError: null };
  }
  const rows = await prisma.agent.findMany({
    where: { treasuryId: treasury.id },
    orderBy: { createdAt: "desc" },
  });

  let chainError: string | null = null;
  const agents = await Promise.all(
    rows.map(async (agent) => {
      if (agent.status === "PENDING" || agent.status === "REVOKED") {
        return toAgentDTO(agent);
      }
      try {
        const state = await readAgentState(
          { contractId: treasury.contractId, ownerAddress: treasury.ownerAddress },
          agent.stellarAddress,
        );
        return toAgentDTO(
          agent,
          state.permission
            ? {
                active: state.permission.active,
                canExecute: state.permission.canExecute,
                perTxLimitStroops: state.permission.perTxLimit.toString(),
                dailyLimitStroops: state.permission.dailyLimit.toString(),
                spentTodayStroops: state.spentToday.toString(),
              }
            : null,
        );
      } catch (error) {
        chainError =
          error instanceof AppError
            ? error.message
            : "Could not read agent mandates from the Stellar network.";
        return toAgentDTO(agent);
      }
    }),
  );

  return { agents, chainError };
}

export async function getAgentForOwner(ownerAddress: string, agentId: string) {
  const treasury = await requireTreasury(ownerAddress);
  const agent = await prisma.agent.findFirst({
    where: { id: agentId, treasuryId: treasury.id },
  });
  if (!agent) {
    throw notFound("AGENT_NOT_FOUND", "This agent was not found.");
  }
  return { treasury, agent };
}

export interface RegisterAgentInput {
  name: string;
  stellarAddress: string;
  perTxLimit: string;
  dailyLimit: string;
  canExecute: boolean;
}

export async function registerAgent(
  ownerAddress: string,
  input: RegisterAgentInput,
): Promise<{ agent: AgentDTO; apiKey: string }> {
  const treasury = await requireTreasury(ownerAddress);
  const fields = validateAgentFields(input);
  if (fields.stellarAddress === ownerAddress) {
    throw new DomainError("AGENT_ADDRESS_INVALID", "The agent address cannot be the owner's address.");
  }
  if (fields.stellarAddress === treasury.contractId) {
    throw new DomainError("AGENT_ADDRESS_INVALID", "The agent address cannot be the treasury contract.");
  }

  const existing = await prisma.agent.findUnique({
    where: {
      treasuryId_stellarAddress: {
        treasuryId: treasury.id,
        stellarAddress: fields.stellarAddress,
      },
    },
  });
  if (existing) {
    throw conflict(
      "AGENT_ADDRESS_EXISTS",
      existing.status === "REVOKED"
        ? "A revoked agent already uses this Stellar address. Register a different agent account."
        : "An agent with this Stellar address is already registered.",
    );
  }

  const { rawKey, apiKeyHash } = generateApiKey();
  const agent = await prisma.agent.create({
    data: {
      treasuryId: treasury.id,
      name: fields.name,
      stellarAddress: fields.stellarAddress,
      apiKeyHash,
      status: "PENDING",
      perTxLimit: fields.perTxLimit.toString(),
      dailyLimit: fields.dailyLimit.toString(),
      canExecute: fields.canExecute,
    },
  });

  return { agent: toAgentDTO(agent), apiKey: rawKey };
}

export type AgentStateChangeMode = "ACTIVATE" | "PAUSE";

export async function prepareAgentStateChange(
  ownerAddress: string,
  agentId: string,
  mode: AgentStateChangeMode,
): Promise<{ action: PreparedActionDTO; agent: AgentDTO }> {
  const { treasury, agent } = await getAgentForOwner(ownerAddress, agentId);

  if (agent.status === "REVOKED") {
    throw conflict("AGENT_REVOKED", "This agent was revoked on-chain and cannot be reactivated.");
  }
  if (mode === "ACTIVATE" && agent.status === "ACTIVE") {
    throw conflict("AGENT_ALREADY_ACTIVE", "This agent is already active on-chain.");
  }
  if (mode === "PAUSE" && agent.status !== "ACTIVE") {
    throw conflict("AGENT_NOT_ACTIVE", "Only an active agent can be paused.");
  }

  const active = mode === "ACTIVATE";
  const payload: SetAgentPayload = {
    agentId: agent.id,
    name: agent.name,
    stellarAddress: agent.stellarAddress,
    perTxLimitStroops: agent.perTxLimit,
    dailyLimitStroops: agent.dailyLimit,
    canExecute: agent.canExecute,
    active,
    mode: mode === "ACTIVATE" ? "ACTIVATE" : "PAUSE",
  };

  const action = await prepareAction({
    kind: "SET_AGENT",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "set_agent",
    args: [
      scAddress(agent.stellarAddress),
      scI128(BigInt(agent.perTxLimit)),
      scI128(BigInt(agent.dailyLimit)),
      scBool(agent.canExecute),
      scBool(active),
    ],
    payload: payload as unknown as Record<string, unknown>,
    summary: active
      ? `Activate agent ${agent.name} on-chain`
      : `Pause agent ${agent.name} on-chain`,
  });

  return { action, agent: toAgentDTO(agent) };
}

export interface UpdateAgentInput {
  name?: string;
  perTxLimit?: string;
  dailyLimit?: string;
  canExecute?: boolean;
}

export async function updateAgent(
  ownerAddress: string,
  agentId: string,
  input: UpdateAgentInput,
): Promise<{ action: PreparedActionDTO | null; agent: AgentDTO }> {
  const { treasury, agent } = await getAgentForOwner(ownerAddress, agentId);
  if (agent.status === "REVOKED") {
    throw conflict("AGENT_REVOKED", "Revoked agents cannot be modified.");
  }

  // Stored limits are already in stroops; only user-supplied limits are parsed
  // from token units. Re-parsing stored values would multiply them by 10^7.
  const fields = {
    name: validateAgentName(input.name ?? agent.name),
    perTxLimit:
      input.perTxLimit !== undefined ? parsePositiveStroops(input.perTxLimit) : BigInt(agent.perTxLimit),
    dailyLimit:
      input.dailyLimit !== undefined ? parsePositiveStroops(input.dailyLimit) : BigInt(agent.dailyLimit),
    canExecute: input.canExecute ?? agent.canExecute,
  };
  validateAgentLimits(fields.perTxLimit, fields.dailyLimit);

  if (agent.status === "PENDING") {
    const updated = await prisma.agent.update({
      where: { id: agent.id },
      data: {
        name: fields.name,
        perTxLimit: fields.perTxLimit.toString(),
        dailyLimit: fields.dailyLimit.toString(),
        canExecute: fields.canExecute,
      },
    });
    return { action: null, agent: toAgentDTO(updated) };
  }

  const active = agent.status === "ACTIVE";
  const payload: SetAgentPayload = {
    agentId: agent.id,
    name: fields.name,
    stellarAddress: agent.stellarAddress,
    perTxLimitStroops: fields.perTxLimit.toString(),
    dailyLimitStroops: fields.dailyLimit.toString(),
    canExecute: fields.canExecute,
    active,
    mode: "UPDATE",
  };

  const action = await prepareAction({
    kind: "SET_AGENT",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "set_agent",
    args: [
      scAddress(agent.stellarAddress),
      scI128(fields.perTxLimit),
      scI128(fields.dailyLimit),
      scBool(fields.canExecute),
      scBool(active),
    ],
    payload: payload as unknown as Record<string, unknown>,
    summary: `Update on-chain mandate for agent ${fields.name}`,
  });

  return { action, agent: toAgentDTO(agent) };
}

export async function prepareRemoveAgent(
  ownerAddress: string,
  agentId: string,
): Promise<{ action: PreparedActionDTO; agent: AgentDTO }> {
  const { treasury, agent } = await getAgentForOwner(ownerAddress, agentId);
  if (agent.status === "REVOKED") {
    throw conflict("AGENT_ALREADY_REVOKED", "This agent is already revoked on-chain.");
  }

  const payload: RemoveAgentPayload = {
    agentId: agent.id,
    stellarAddress: agent.stellarAddress,
  };

  const action = await prepareAction({
    kind: "REMOVE_AGENT",
    ownerAddress,
    treasuryId: treasury.id,
    agentId: null,
    signerAddress: ownerAddress,
    contractId: treasury.contractId,
    method: "remove_agent",
    args: [scAddress(agent.stellarAddress)],
    payload: payload as unknown as Record<string, unknown>,
    summary: `Revoke agent ${agent.name} on-chain`,
  });

  return { action, agent: toAgentDTO(agent) };
}

export interface AuthenticatedAgent {
  agent: Agent;
  treasury: Treasury;
}

/**
 * Rotates an agent's API key. The previous key stops working immediately; the
 * new raw key is returned once and only its hash is stored.
 */
export async function rotateAgentKey(
  ownerAddress: string,
  agentId: string,
): Promise<{ agent: AgentDTO; apiKey: string }> {
  const { agent } = await getAgentForOwner(ownerAddress, agentId);
  if (agent.status === "REVOKED") {
    throw conflict("AGENT_REVOKED", "Revoked agents cannot be modified.");
  }
  const { rawKey, apiKeyHash } = generateApiKey();
  const updated = await prisma.agent.update({
    where: { id: agent.id },
    data: { apiKeyHash },
  });
  return { agent: toAgentDTO(updated), apiKey: rawKey };
}

/**
 * Authenticates an agent API request using `Authorization: Bearer kd_...`.
 * Only agents that are ACTIVE on-chain (DB state synced from confirmed
 * transactions) may use the agent API.
 */
export async function authenticateAgentRequest(request: NextRequest): Promise<AuthenticatedAgent> {
  const header = request.headers.get("authorization");
  if (!header || !/^Bearer\s+/i.test(header)) {
    throw unauthorized(
      "AGENT_AUTH_REQUIRED",
      "Provide an agent API key using the Authorization: Bearer kd_... header.",
    );
  }
  const rawKey = header.replace(/^Bearer\s+/i, "").trim();
  if (!rawKey.startsWith(AGENT_API_KEY_PREFIX) || rawKey.length < 40) {
    throw unauthorized("AGENT_AUTH_INVALID", "The agent API key is not valid.");
  }

  const agent = await prisma.agent.findUnique({ where: { apiKeyHash: hashApiKey(rawKey) } });
  if (!agent) {
    throw unauthorized("AGENT_AUTH_INVALID", "The agent API key is not valid.");
  }

  await enforceRateLimit(`agent:${agent.id}`, getConfig().limits.agentPerMinute, 60_000);

  if (agent.status === "PENDING") {
    throw forbidden(
      "AGENT_NOT_ACTIVE",
      "This agent is waiting for the owner to activate it on-chain.",
    );
  }
  if (agent.status === "PAUSED") {
    throw forbidden("AGENT_PAUSED", "This agent is paused by the owner.");
  }
  if (agent.status === "REVOKED") {
    throw forbidden("AGENT_REVOKED", "This agent has been revoked by the owner.");
  }

  const treasury = await prisma.treasury.findUnique({ where: { id: agent.treasuryId } });
  if (!treasury) {
    throw new AppError(500, "TREASURY_MISSING", "The agent's treasury no longer exists.");
  }

  await prisma.agent.update({
    where: { id: agent.id },
    data: { lastUsedAt: new Date() },
  });

  return { agent, treasury };
}

export async function buildAgentProfile(agent: Agent): Promise<AgentProfileDTO> {
  const treasury = await prisma.treasury.findUniqueOrThrow({ where: { id: agent.treasuryId } });
  const [{ chain, chainError }, agentState] = await Promise.all([
    readChainStateSafe(treasury),
    (async () => {
      try {
        return {
          state: await readAgentState(
            { contractId: treasury.contractId, ownerAddress: treasury.ownerAddress },
            agent.stellarAddress,
          ),
          error: null as string | null,
        };
      } catch (error) {
        return {
          state: null,
          error:
            error instanceof AppError
              ? error.message
              : "Could not read the agent mandate from the Stellar network.",
        };
      }
    })(),
  ]);

  return {
    agent: {
      id: agent.id,
      name: agent.name,
      stellarAddress: agent.stellarAddress,
      status: agent.status as AgentProfileDTO["agent"]["status"],
      perTxLimitStroops: agent.perTxLimit,
      dailyLimitStroops: agent.dailyLimit,
      canExecute: agent.canExecute,
      lastUsedAt: agent.lastUsedAt?.toISOString() ?? null,
      activatedAt: agent.activatedAt?.toISOString() ?? null,
      revokedAt: agent.revokedAt?.toISOString() ?? null,
      txHash: agent.txHash,
      createdAt: agent.createdAt.toISOString(),
      explorerUrl: agent.txHash ? explorerTxUrl(agent.txHash) : null,
      onchain: agentState.state?.permission
        ? {
            active: agentState.state.permission.active,
            canExecute: agentState.state.permission.canExecute,
            perTxLimitStroops: agentState.state.permission.perTxLimit.toString(),
            dailyLimitStroops: agentState.state.permission.dailyLimit.toString(),
            spentTodayStroops: agentState.state.spentToday.toString(),
          }
        : null,
    },
    treasury: toTreasuryDTO(treasury),
    chain,
    chainError,
    onchainAgent: agentState.state?.permission
      ? {
          active: agentState.state.permission.active,
          canExecute: agentState.state.permission.canExecute,
          perTxLimitStroops: agentState.state.permission.perTxLimit.toString(),
          dailyLimitStroops: agentState.state.permission.dailyLimit.toString(),
          spentTodayStroops: agentState.state.spentToday.toString(),
        }
      : null,
    onchainAgentError: agentState.error,
  };
}
