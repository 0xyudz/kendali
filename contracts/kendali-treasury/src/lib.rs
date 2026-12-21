#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, token,
    Address, Bytes, Env, String, Vec,
};

const BPS_DENOMINATOR: u32 = 10_000;
const MAX_ALLOCATION_RULES: u32 = 20;
const MAX_RECIPIENTS: u32 = 50;
const MAX_DESCRIPTION_BYTES: u32 = 140;
const MAX_REF_BYTES: u32 = 64;
const INSTANCE_TTL_THRESHOLD: u32 = 17_280;
const INSTANCE_TTL_EXTEND_TO: u32 = 518_400;
const REF_TTL_THRESHOLD: u32 = 17_280;
const REF_TTL_EXTEND_TO: u32 = 1_036_800;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    Unauthorized = 1,
    InvalidAmount = 2,
    PolicyInactive = 3,
    Paused = 4,
    PerTxLimitExceeded = 5,
    DailyLimitExceeded = 6,
    RecipientNotAllowed = 7,
    OutsideAllowedHours = 8,
    ApprovalRequired = 9,
    AgentInactive = 10,
    AgentLimitExceeded = 11,
    DuplicatePayment = 12,
    InsufficientBalance = 13,
    InvalidPolicy = 14,
    InvalidAllocation = 15,
    NoAllocationRules = 16,
    TooManyRecipients = 17,
    InvalidDescription = 18,
    AgentExecutionDisabled = 19,
    InvalidReference = 20,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PolicyConfig {
    pub per_tx_limit: i128,
    pub daily_limit: i128,
    pub approval_threshold: i128,
    pub start_hour: u32,
    pub end_hour: u32,
    pub allowed_recipients: Vec<Address>,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentPermission {
    pub per_tx_limit: i128,
    pub daily_limit: i128,
    pub can_execute: bool,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AllocationRule {
    pub label: String,
    pub destination: Address,
    pub bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DaySpend {
    pub day: u64,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    Token,
    Policy,
    Paused,
    SpentToday,
    AllocationRules,
    Agent(Address),
    AgentSpent(Address),
    ExecutedRef(Bytes),
}

#[contract]
pub struct KendaliTreasury;

#[contractimpl]
impl KendaliTreasury {
    #[allow(clippy::too_many_arguments)]
    pub fn __constructor(
        env: Env,
        owner: Address,
        token: Address,
        per_tx_limit: i128,
        daily_limit: i128,
        approval_threshold: i128,
        start_hour: u32,
        end_hour: u32,
        allowed_recipients: Vec<Address>,
        active: bool,
    ) {
        if validate_policy(
            per_tx_limit,
            daily_limit,
            approval_threshold,
            start_hour,
            end_hour,
            &allowed_recipients,
        )
        .is_err()
        {
            panic_with_error!(&env, Error::InvalidPolicy);
        }

        let storage = env.storage().instance();
        storage.set(&DataKey::Owner, &owner);
        storage.set(&DataKey::Token, &token);
        storage.set(
            &DataKey::Policy,
            &PolicyConfig {
                per_tx_limit,
                daily_limit,
                approval_threshold,
                start_hour,
                end_hour,
                allowed_recipients,
                active,
            },
        );
        storage.set(&DataKey::Paused, &false);
        bump_instance(&env);
    }

    /// Moves tokens from a depositor into the treasury contract.
    pub fn deposit(env: Env, from: Address, amount: i128) {
        from.require_auth();
        bump_instance(&env);
        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let token = token_client(&env);
        token.transfer(&from, &env.current_contract_address(), &amount);
        env.events()
            .publish((symbol_short!("deposit"), from), amount);
    }

    /// Owner-only withdrawal. Withdrawals are the owner's escape hatch and are
    /// intentionally not constrained by the spending policy.
    pub fn withdraw(env: Env, to: Address, amount: i128) {
        let owner = read_owner(&env);
        owner.require_auth();
        bump_instance(&env);
        if amount <= 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let token = token_client(&env);
        let balance = token.balance(&env.current_contract_address());
        if balance < amount {
            panic_with_error!(&env, Error::InsufficientBalance);
        }
        token.transfer(&env.current_contract_address(), &to, &amount);
        env.events().publish((symbol_short!("withdraw"), to), amount);
    }

    /// Executes a policy-checked payment. The owner can execute any payment
    /// within the policy. An agent can only execute when it is active, has the
    /// execute permission, stays inside its own mandate, and the amount is
    /// below the owner-approval threshold.
    #[allow(clippy::too_many_arguments)]
    pub fn pay(
        env: Env,
        executor: Address,
        recipient: Address,
        amount: i128,
        description: String,
        payment_ref: Bytes,
    ) -> Result<(), Error> {
        executor.require_auth();
        bump_instance(&env);

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if description.len() > MAX_DESCRIPTION_BYTES {
            return Err(Error::InvalidDescription);
        }
        if payment_ref.is_empty() || payment_ref.len() > MAX_REF_BYTES {
            return Err(Error::InvalidReference);
        }

        let owner = read_owner(&env);
        let policy = read_policy(&env);
        let is_owner = executor == owner;

        if !policy.active {
            return Err(Error::PolicyInactive);
        }
        if read_paused(&env) {
            return Err(Error::Paused);
        }
        if amount > policy.per_tx_limit {
            return Err(Error::PerTxLimitExceeded);
        }
        if !recipient_allowed(&policy, &recipient) {
            return Err(Error::RecipientNotAllowed);
        }
        if !within_allowed_hours(&env, &policy) {
            return Err(Error::OutsideAllowedHours);
        }

        let today = current_day(&env);
        let (spent_day, mut spent_today) = read_spent_today(&env);
        if spent_day != today {
            spent_today = 0;
        }
        if spent_today + amount > policy.daily_limit {
            return Err(Error::DailyLimitExceeded);
        }

        let mut agent_spend: Option<DaySpend> = None;
        if !is_owner {
            let agent = read_agent(&env, &executor).ok_or(Error::Unauthorized)?;
            if !agent.active {
                return Err(Error::AgentInactive);
            }
            if !agent.can_execute {
                return Err(Error::AgentExecutionDisabled);
            }
            if policy.approval_threshold <= 0 || amount >= policy.approval_threshold {
                return Err(Error::ApprovalRequired);
            }
            if amount > agent.per_tx_limit {
                return Err(Error::AgentLimitExceeded);
            }

            let (agent_day, agent_spent) = read_agent_spent(&env, &executor);
            let next_agent_spent = if agent_day == today {
                agent_spent + amount
            } else {
                amount
            };
            if next_agent_spent > agent.daily_limit {
                return Err(Error::AgentLimitExceeded);
            }
            agent_spend = Some(DaySpend {
                day: today,
                amount: next_agent_spent,
            });
        }

        let ref_key = DataKey::ExecutedRef(payment_ref.clone());
        if env.storage().persistent().has(&ref_key) {
            return Err(Error::DuplicatePayment);
        }

        let token = token_client(&env);
        let contract_address = env.current_contract_address();
        if token.balance(&contract_address) < amount {
            return Err(Error::InsufficientBalance);
        }

        // Checks-effects-interactions: state is written before the external
        // token call. A failed transfer reverts the whole invocation.
        env.storage().persistent().set(&ref_key, &true);
        env.storage().persistent().extend_ttl(
            &ref_key,
            REF_TTL_THRESHOLD,
            REF_TTL_EXTEND_TO,
        );
        write_spent_today(
            &env,
            DaySpend {
                day: today,
                amount: spent_today + amount,
            },
        );
        if let Some(spend) = agent_spend {
            write_agent_spent(&env, &executor, spend);
        }

        token.transfer(&contract_address, &recipient, &amount);

        env.events().publish(
            (symbol_short!("pay"), executor),
            (recipient, amount, payment_ref),
        );
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn configure_policy(
        env: Env,
        per_tx_limit: i128,
        daily_limit: i128,
        approval_threshold: i128,
        start_hour: u32,
        end_hour: u32,
        allowed_recipients: Vec<Address>,
        active: bool,
    ) -> Result<(), Error> {
        let owner = read_owner(&env);
        owner.require_auth();
        bump_instance(&env);
        validate_policy(
            per_tx_limit,
            daily_limit,
            approval_threshold,
            start_hour,
            end_hour,
            &allowed_recipients,
        )?;

        env.storage().instance().set(
            &DataKey::Policy,
            &PolicyConfig {
                per_tx_limit,
                daily_limit,
                approval_threshold,
                start_hour,
                end_hour,
                allowed_recipients,
                active,
            },
        );
        env.events().publish(
            (symbol_short!("policy"), owner),
            (per_tx_limit, daily_limit, approval_threshold, active),
        );
        Ok(())
    }

    pub fn set_agent(
        env: Env,
        agent: Address,
        per_tx_limit: i128,
        daily_limit: i128,
        can_execute: bool,
        active: bool,
    ) -> Result<(), Error> {
        let owner = read_owner(&env);
        owner.require_auth();
        bump_instance(&env);

        if agent == owner {
            return Err(Error::InvalidPolicy);
        }
        if per_tx_limit <= 0 || daily_limit <= 0 || daily_limit < per_tx_limit {
            return Err(Error::InvalidPolicy);
        }

        env.storage().instance().set(
            &DataKey::Agent(agent.clone()),
            &AgentPermission {
                per_tx_limit,
                daily_limit,
                can_execute,
                active,
            },
        );
        env.events().publish(
            (symbol_short!("agent"), owner),
            (agent, per_tx_limit, daily_limit, can_execute, active),
        );
        Ok(())
    }

    pub fn remove_agent(env: Env, agent: Address) {
        let owner = read_owner(&env);
        owner.require_auth();
        bump_instance(&env);
        env.storage().instance().remove(&DataKey::Agent(agent.clone()));
        env.storage()
            .instance()
            .remove(&DataKey::AgentSpent(agent.clone()));
        env.events().publish((symbol_short!("revoke"), owner), agent);
    }

    pub fn set_paused(env: Env, paused: bool) {
        let owner = read_owner(&env);
        owner.require_auth();
        bump_instance(&env);
        env.storage().instance().set(&DataKey::Paused, &paused);
        env.events().publish((symbol_short!("pause"), owner), paused);
    }

    pub fn set_allocation_rules(
        env: Env,
        rules: Vec<AllocationRule>,
    ) -> Result<(), Error> {
        let owner = read_owner(&env);
        owner.require_auth();
        bump_instance(&env);
        validate_allocation_rules(&env, &rules)?;
        env.storage()
            .instance()
            .set(&DataKey::AllocationRules, &rules);
        env.events()
            .publish((symbol_short!("alloc"), owner), rules.len());
        Ok(())
    }

    pub fn clear_allocation_rules(env: Env) {
        let owner = read_owner(&env);
        owner.require_auth();
        bump_instance(&env);
        env.storage()
            .instance()
            .remove(&DataKey::AllocationRules);
        env.events().publish((symbol_short!("alloc"), owner), 0u32);
    }

    /// Distributes `total_amount` across the configured rules in one atomic
    /// invocation. Any failed transfer reverts every transfer.
    pub fn execute_allocation(
        env: Env,
        total_amount: i128,
        allocation_ref: Bytes,
    ) -> Result<(), Error> {
        let owner = read_owner(&env);
        owner.require_auth();
        bump_instance(&env);

        if total_amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if allocation_ref.is_empty() || allocation_ref.len() > MAX_REF_BYTES {
            return Err(Error::InvalidReference);
        }
        let rules = read_allocation_rules(&env);
        if rules.is_empty() {
            return Err(Error::NoAllocationRules);
        }
        validate_allocation_rules(&env, &rules)?;

        let ref_key = DataKey::ExecutedRef(allocation_ref.clone());
        if env.storage().persistent().has(&ref_key) {
            return Err(Error::DuplicatePayment);
        }

        let token = token_client(&env);
        let contract_address = env.current_contract_address();
        if token.balance(&contract_address) < total_amount {
            return Err(Error::InsufficientBalance);
        }

        let shares = compute_allocation_shares(&env, total_amount, &rules)?;

        env.storage().persistent().set(&ref_key, &true);
        env.storage().persistent().extend_ttl(
            &ref_key,
            REF_TTL_THRESHOLD,
            REF_TTL_EXTEND_TO,
        );

        for (index, share) in shares.iter().enumerate() {
            if share > 0 {
                let rule = rules.get(index as u32).unwrap();
                token.transfer(&contract_address, &rule.destination, &share);
            }
        }

        env.events().publish(
            (symbol_short!("alloc"), owner),
            (total_amount, allocation_ref),
        );
        Ok(())
    }

    // ---- Views ----

    pub fn get_owner(env: Env) -> Address {
        read_owner(&env)
    }

    pub fn get_token(env: Env) -> Address {
        read_token(&env)
    }

    pub fn get_policy(env: Env) -> PolicyConfig {
        read_policy(&env)
    }

    pub fn get_paused(env: Env) -> bool {
        read_paused(&env)
    }

    pub fn get_spent_today(env: Env) -> i128 {
        let today = current_day(&env);
        let (day, amount) = read_spent_today(&env);
        if day == today {
            amount
        } else {
            0
        }
    }

    pub fn get_agent(env: Env, agent: Address) -> Option<AgentPermission> {
        read_agent(&env, &agent)
    }

    pub fn get_agent_spent_today(env: Env, agent: Address) -> i128 {
        let today = current_day(&env);
        let (day, amount) = read_agent_spent(&env, &agent);
        if day == today {
            amount
        } else {
            0
        }
    }

    pub fn get_allocation_rules(env: Env) -> Vec<AllocationRule> {
        read_allocation_rules(&env)
    }

    pub fn is_ref_executed(env: Env, reference: Bytes) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::ExecutedRef(reference))
    }

    /// Permissionless keeper entrypoint: extends the contract instance TTL so a
    /// treasury that sits idle for a long time is not archived by the network.
    /// It moves no funds and changes no policy, so it needs no authorization.
    pub fn extend_instance_ttl(env: Env) {
        bump_instance(&env);
    }

    /// Permissionless keeper entrypoint that renews the replay-protection TTL of
    /// already-executed references.
    ///
    /// A `pay` / `execute_allocation` replay check can never renew these entries
    /// itself: the host rolls back every storage change made by an invocation
    /// that returns an error, so extending the TTL while rejecting a duplicate
    /// would not persist. This entrypoint succeeds, so the extension is stored.
    /// References that do not exist are skipped, so it is always safe to call.
    pub fn renew_executed_refs(env: Env, references: Vec<Bytes>) {
        bump_instance(&env);
        let storage = env.storage().persistent();
        for reference in references.iter() {
            let key = DataKey::ExecutedRef(reference);
            if storage.has(&key) {
                storage.extend_ttl(&key, REF_TTL_THRESHOLD, REF_TTL_EXTEND_TO);
            }
        }
    }

    pub fn get_balance(env: Env) -> i128 {
        token_client(&env).balance(&env.current_contract_address())
    }
}

// ---- Internal helpers ----

fn read_owner(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Owner)
        .expect("treasury owner not initialized")
}

fn read_token(env: &Env) -> Address {
    env.storage()
        .instance()
        .get(&DataKey::Token)
        .expect("treasury token not initialized")
}

fn read_policy(env: &Env) -> PolicyConfig {
    env.storage()
        .instance()
        .get(&DataKey::Policy)
        .expect("treasury policy not initialized")
}

fn read_paused(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::Paused)
        .unwrap_or(false)
}

fn read_agent(env: &Env, agent: &Address) -> Option<AgentPermission> {
    env.storage()
        .instance()
        .get(&DataKey::Agent(agent.clone()))
}

fn read_spent_today(env: &Env) -> (u64, i128) {
    let spend: Option<DaySpend> = env.storage().instance().get(&DataKey::SpentToday);
    match spend {
        Some(value) => (value.day, value.amount),
        None => (0, 0),
    }
}

fn write_spent_today(env: &Env, spend: DaySpend) {
    env.storage().instance().set(&DataKey::SpentToday, &spend);
}

fn read_agent_spent(env: &Env, agent: &Address) -> (u64, i128) {
    let spend: Option<DaySpend> = env
        .storage()
        .instance()
        .get(&DataKey::AgentSpent(agent.clone()));
    match spend {
        Some(value) => (value.day, value.amount),
        None => (0, 0),
    }
}

fn write_agent_spent(env: &Env, agent: &Address, spend: DaySpend) {
    env.storage()
        .instance()
        .set(&DataKey::AgentSpent(agent.clone()), &spend);
}

fn read_allocation_rules(env: &Env) -> Vec<AllocationRule> {
    env.storage()
        .instance()
        .get(&DataKey::AllocationRules)
        .unwrap_or_else(|| Vec::new(env))
}

fn token_client(env: &Env) -> token::Client<'_> {
    token::Client::new(env, &read_token(env))
}

fn current_day(env: &Env) -> u64 {
    env.ledger().timestamp() / 86_400
}

fn current_hour(env: &Env) -> u32 {
    ((env.ledger().timestamp() / 3_600) % 24) as u32
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

fn validate_policy(
    per_tx_limit: i128,
    daily_limit: i128,
    approval_threshold: i128,
    start_hour: u32,
    end_hour: u32,
    allowed_recipients: &Vec<Address>,
) -> Result<(), Error> {
    if per_tx_limit <= 0 || daily_limit <= 0 || daily_limit < per_tx_limit {
        return Err(Error::InvalidPolicy);
    }
    if approval_threshold < 0 {
        return Err(Error::InvalidPolicy);
    }
    if start_hour > 23 || end_hour < 1 || end_hour > 24 || start_hour == end_hour {
        return Err(Error::InvalidPolicy);
    }
    if allowed_recipients.len() > MAX_RECIPIENTS {
        return Err(Error::TooManyRecipients);
    }
    for index in 0..allowed_recipients.len() {
        let address = allowed_recipients.get(index).unwrap();
        for other in (index + 1)..allowed_recipients.len() {
            if address == allowed_recipients.get(other).unwrap() {
                return Err(Error::InvalidPolicy);
            }
        }
    }
    Ok(())
}

fn validate_allocation_rules(env: &Env, rules: &Vec<AllocationRule>) -> Result<(), Error> {
    if rules.is_empty() || rules.len() > MAX_ALLOCATION_RULES {
        return Err(Error::InvalidAllocation);
    }

    let contract_address = env.current_contract_address();
    let mut total_bps: u32 = 0;
    for index in 0..rules.len() {
        let rule = rules.get(index).unwrap();
        if rule.label.len() == 0 || rule.label.len() > 40 {
            return Err(Error::InvalidAllocation);
        }
        if rule.bps == 0 || rule.bps > BPS_DENOMINATOR {
            return Err(Error::InvalidAllocation);
        }
        // A rule that pays the treasury itself would silently burn the share
        // (and skew the split), so it is rejected on-chain, not only in the app.
        if rule.destination == contract_address {
            return Err(Error::InvalidAllocation);
        }
        total_bps += rule.bps;
        for other in (index + 1)..rules.len() {
            if rule.destination == rules.get(other).unwrap().destination {
                return Err(Error::InvalidAllocation);
            }
        }
    }

    if total_bps != BPS_DENOMINATOR {
        return Err(Error::InvalidAllocation);
    }
    Ok(())
}

fn recipient_allowed(policy: &PolicyConfig, recipient: &Address) -> bool {
    if policy.allowed_recipients.is_empty() {
        return true;
    }
    for index in 0..policy.allowed_recipients.len() {
        if &policy.allowed_recipients.get(index).unwrap() == recipient {
            return true;
        }
    }
    false
}

fn within_allowed_hours(env: &Env, policy: &PolicyConfig) -> bool {
    if policy.start_hour == 0 && policy.end_hour == 24 {
        return true;
    }
    let hour = current_hour(env);
    if policy.start_hour < policy.end_hour {
        hour >= policy.start_hour && hour < policy.end_hour
    } else {
        hour >= policy.start_hour || hour < policy.end_hour
    }
}

/// Mirrors the TypeScript largest-remainder implementation. The remaining base
/// units are assigned one at a time to the largest fractional remainders, with
/// ties resolved by rule order.
fn compute_allocation_shares(
    env: &Env,
    total_amount: i128,
    rules: &Vec<AllocationRule>,
) -> Result<Vec<i128>, Error> {
    let denominator = BPS_DENOMINATOR as i128;
    let mut shares: Vec<i128> = Vec::new(env);
    let mut remainders: Vec<i128> = Vec::new(env);
    let mut assigned: i128 = 0;

    for index in 0..rules.len() {
        let rule = rules.get(index).unwrap();
        let exact = total_amount
            .checked_mul(rule.bps as i128)
            .ok_or(Error::InvalidAmount)?;
        let share = exact / denominator;
        let remainder = exact % denominator;
        shares.push_back(share);
        remainders.push_back(remainder);
        assigned += share;
    }

    let mut leftover = total_amount - assigned;
    if leftover < 0 {
        return Err(Error::InvalidAmount);
    }

    let mut bumped: Vec<u32> = Vec::new(env);
    while leftover > 0 {
        let mut best: Option<u32> = None;
        let mut best_remainder: i128 = -1;
        for index in 0..rules.len() {
            if bumped.iter().any(|value| value == index) {
                continue;
            }
            let remainder = remainders.get(index).unwrap();
            if remainder > best_remainder {
                best = Some(index);
                best_remainder = remainder;
            }
        }
        let selected = best.ok_or(Error::InvalidAllocation)?;
        let updated = shares.get(selected).unwrap() + 1;
        shares.set(selected, updated);
        bumped.push_back(selected);
        leftover -= 1;
    }

    let mut verify: i128 = 0;
    for share in shares.iter() {
        verify += share;
    }
    if verify != total_amount {
        return Err(Error::InvalidAllocation);
    }

    Ok(shares)
}

#[cfg(test)]
mod test;
