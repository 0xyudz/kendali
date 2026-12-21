use super::*;
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Ledger,
    },
    token::{StellarAssetClient, TokenClient},
    Env, Vec,
};

const PER_TX: i128 = 100_0000000;
const DAILY: i128 = 500_0000000;
const THRESHOLD: i128 = 50_0000000;

struct Fixture {
    env: Env,
    owner: Address,
    token: Address,
    treasury: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_704_110_400); // 2024-01-01 12:00:00 UTC

    let owner = Address::generate(&env);
    let admin = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(admin).address();

    StellarAssetClient::new(&env, &token).mint(&owner, &1_000_0000000);

    let treasury = env.register(
        KendaliTreasury,
        (
            owner.clone(),
            token.clone(),
            PER_TX,
            DAILY,
            THRESHOLD,
            0u32,
            24u32,
            Vec::<Address>::new(&env),
            true,
        ),
    );

    Fixture {
        env,
        owner,
        token,
        treasury,
    }
}

fn fund(fixture: &Fixture, amount: i128) {
    KendaliTreasuryClient::new(&fixture.env, &fixture.treasury)
        .deposit(&fixture.owner, &amount);
}

fn reference(env: &Env, tag: u8) -> Bytes {
    let mut bytes = [0u8; 32];
    bytes[0] = tag;
    Bytes::from_array(env, &bytes)
}

fn description(env: &Env, text: &str) -> String {
    String::from_str(env, text)
}

fn configure_default(client: &KendaliTreasuryClient, fixture: &Fixture) -> () {
    client.configure_policy(
        &PER_TX,
        &DAILY,
        &THRESHOLD,
        &0u32,
        &24u32,
        &Vec::<Address>::new(&fixture.env),
        &true,
    );
}

#[test]
fn deposit_moves_tokens_into_the_treasury() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let token = TokenClient::new(&fixture.env, &fixture.token);

    fund(&fixture, 250_0000000);

    assert_eq!(token.balance(&fixture.treasury), 250_0000000);
    assert_eq!(client.get_balance(), 250_0000000);
    assert_eq!(client.get_owner(), fixture.owner);
    assert_eq!(client.get_token(), fixture.token);
    assert!(!client.get_paused());
}

#[test]
fn owner_payment_updates_spend_and_blocks_duplicate_reference() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let token = TokenClient::new(&fixture.env, &fixture.token);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 200_0000000);

    let ref_a = reference(&fixture.env, 1);
    client.pay(
        &fixture.owner,
        &recipient,
        &25_0000000,
        &description(&fixture.env, "Invoice 001"),
        &ref_a,
    );

    assert_eq!(token.balance(&recipient), 25_0000000);
    assert_eq!(client.get_spent_today(), 25_0000000);
    assert!(client.is_ref_executed(&ref_a));

    let duplicate = client.try_pay(
        &fixture.owner,
        &recipient,
        &25_0000000,
        &description(&fixture.env, "Invoice 001"),
        &ref_a,
    );
    assert_eq!(duplicate, Err(Ok(Error::DuplicatePayment)));
    assert_eq!(token.balance(&recipient), 25_0000000);
}

#[test]
fn per_transaction_limit_is_enforced() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 500_0000000);

    let result = client.try_pay(
        &fixture.owner,
        &recipient,
        &(PER_TX + 1),
        &description(&fixture.env, "Too large"),
        &reference(&fixture.env, 2),
    );
    assert_eq!(result, Err(Ok(Error::PerTxLimitExceeded)));
}

#[test]
fn daily_limit_is_enforced_and_resets_at_utc_midnight() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 500_0000000);
    configure_default(&client, &fixture);
    client.configure_policy(
        &100_0000000,
        &100_0000000,
        &THRESHOLD,
        &0u32,
        &24u32,
        &Vec::<Address>::new(&fixture.env),
        &true,
    );

    client.pay(
        &fixture.owner,
        &recipient,
        &60_0000000,
        &description(&fixture.env, "First"),
        &reference(&fixture.env, 3),
    );

    let over = client.try_pay(
        &fixture.owner,
        &recipient,
        &50_0000000,
        &description(&fixture.env, "Over daily"),
        &reference(&fixture.env, 4),
    );
    assert_eq!(over, Err(Ok(Error::DailyLimitExceeded)));

    fixture.env.ledger().set_timestamp(1_704_110_400 + 86_400);
    assert_eq!(client.get_spent_today(), 0);

    client.pay(
        &fixture.owner,
        &recipient,
        &50_0000000,
        &description(&fixture.env, "Next day"),
        &reference(&fixture.env, 5),
    );
    assert_eq!(client.get_spent_today(), 50_0000000);
}

#[test]
fn allowed_recipients_are_enforced() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let allowed = Address::generate(&fixture.env);
    let blocked = Address::generate(&fixture.env);
    fund(&fixture, 200_0000000);

    client.configure_policy(
        &PER_TX,
        &DAILY,
        &THRESHOLD,
        &0u32,
        &24u32,
        &Vec::from_array(&fixture.env, [allowed.clone()]),
        &true,
    );

    let result = client.try_pay(
        &fixture.owner,
        &blocked,
        &10_0000000,
        &description(&fixture.env, "Blocked"),
        &reference(&fixture.env, 6),
    );
    assert_eq!(result, Err(Ok(Error::RecipientNotAllowed)));

    client.pay(
        &fixture.owner,
        &allowed,
        &10_0000000,
        &description(&fixture.env, "Allowed"),
        &reference(&fixture.env, 7),
    );
}

#[test]
fn allowed_hours_are_enforced_in_utc() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 200_0000000);

    client.configure_policy(
        &PER_TX,
        &DAILY,
        &THRESHOLD,
        &9u32,
        &17u32,
        &Vec::<Address>::new(&fixture.env),
        &true,
    );

    fixture.env.ledger().set_timestamp(1_704_139_200); // 20:00 UTC
    let result = client.try_pay(
        &fixture.owner,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "After hours"),
        &reference(&fixture.env, 8),
    );
    assert_eq!(result, Err(Ok(Error::OutsideAllowedHours)));

    fixture.env.ledger().set_timestamp(1_704_110_400); // 12:00 UTC
    client.pay(
        &fixture.owner,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "In hours"),
        &reference(&fixture.env, 9),
    );
}

#[test]
fn overnight_allowed_hours_wrap_correctly() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 200_0000000);

    client.configure_policy(
        &PER_TX,
        &DAILY,
        &THRESHOLD,
        &22u32,
        &6u32,
        &Vec::<Address>::new(&fixture.env),
        &true,
    );

    fixture.env.ledger().set_timestamp(1_704_139_200); // 20:00 UTC
    let result = client.try_pay(
        &fixture.owner,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "Too early"),
        &reference(&fixture.env, 10),
    );
    assert_eq!(result, Err(Ok(Error::OutsideAllowedHours)));

    fixture.env.ledger().set_timestamp(1_704_146_400); // 22:00 UTC
    client.pay(
        &fixture.owner,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "Overnight"),
        &reference(&fixture.env, 11),
    );
}

#[test]
fn agents_are_limited_by_their_own_mandate() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let agent = Address::generate(&fixture.env);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 500_0000000);

    client.set_agent(
        &agent,
        &40_0000000,
        &80_0000000,
        &true,
        &true,
    );

    client.pay(
        &agent,
        &recipient,
        &30_0000000,
        &description(&fixture.env, "Agent payment 1"),
        &reference(&fixture.env, 12),
    );
    client.pay(
        &agent,
        &recipient,
        &30_0000000,
        &description(&fixture.env, "Agent payment 2"),
        &reference(&fixture.env, 13),
    );

    let over_daily = client.try_pay(
        &agent,
        &recipient,
        &30_0000000,
        &description(&fixture.env, "Agent payment 3"),
        &reference(&fixture.env, 14),
    );
    assert_eq!(over_daily, Err(Ok(Error::AgentLimitExceeded)));

    let over_per_tx = client.try_pay(
        &agent,
        &recipient,
        &45_0000000,
        &description(&fixture.env, "Agent per tx"),
        &reference(&fixture.env, 15),
    );
    assert_eq!(over_per_tx, Err(Ok(Error::AgentLimitExceeded)));

    assert_eq!(client.get_agent_spent_today(&agent), 60_0000000);
}

#[test]
fn agent_cannot_execute_at_or_above_approval_threshold() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let agent = Address::generate(&fixture.env);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 500_0000000);

    client.set_agent(
        &agent,
        &100_0000000,
        &200_0000000,
        &true,
        &true,
    );

    let at_threshold = client.try_pay(
        &agent,
        &recipient,
        &THRESHOLD,
        &description(&fixture.env, "Needs owner"),
        &reference(&fixture.env, 16),
    );
    assert_eq!(at_threshold, Err(Ok(Error::ApprovalRequired)));

    client.pay(
        &fixture.owner,
        &recipient,
        &THRESHOLD,
        &description(&fixture.env, "Owner approved"),
        &reference(&fixture.env, 17),
    );
}

#[test]
fn inactive_or_non_executing_agents_are_rejected() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let agent = Address::generate(&fixture.env);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 500_0000000);

    client.set_agent(&agent, &40_0000000, &80_0000000, &true, &false);
    let inactive = client.try_pay(
        &agent,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "Inactive"),
        &reference(&fixture.env, 18),
    );
    assert_eq!(inactive, Err(Ok(Error::AgentInactive)));

    client.set_agent(&agent, &40_0000000, &80_0000000, &false, &true);
    let disabled = client.try_pay(
        &agent,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "Disabled"),
        &reference(&fixture.env, 19),
    );
    assert_eq!(disabled, Err(Ok(Error::AgentExecutionDisabled)));

    let unknown = Address::generate(&fixture.env);
    let unauthorized = client.try_pay(
        &unknown,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "Unknown"),
        &reference(&fixture.env, 20),
    );
    assert_eq!(unauthorized, Err(Ok(Error::Unauthorized)));
}

#[test]
fn removing_an_agent_revokes_access() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let agent = Address::generate(&fixture.env);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 500_0000000);

    client.set_agent(&agent, &40_0000000, &80_0000000, &true, &true);
    client.remove_agent(&agent);

    assert!(client.get_agent(&agent).is_none());
    let result = client.try_pay(
        &agent,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "Revoked"),
        &reference(&fixture.env, 21),
    );
    assert_eq!(result, Err(Ok(Error::Unauthorized)));
}

#[test]
fn pause_blocks_payments_but_not_deposits() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let recipient = Address::generate(&fixture.env);
    fund(&fixture, 200_0000000);

    client.set_paused(&true);
    assert!(client.get_paused());

    let result = client.try_pay(
        &fixture.owner,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "Paused"),
        &reference(&fixture.env, 22),
    );
    assert_eq!(result, Err(Ok(Error::Paused)));

    fund(&fixture, 10_0000000);
    assert_eq!(client.get_balance(), 210_0000000);

    client.set_paused(&false);
    client.pay(
        &fixture.owner,
        &recipient,
        &10_0000000,
        &description(&fixture.env, "Unpaused"),
        &reference(&fixture.env, 23),
    );
}

#[test]
fn owner_withdrawal_is_not_policy_limited() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let token = TokenClient::new(&fixture.env, &fixture.token);
    let destination = Address::generate(&fixture.env);
    fund(&fixture, 200_0000000);

    client.withdraw(&destination, &150_0000000);
    assert_eq!(token.balance(&destination), 150_0000000);
    assert_eq!(client.get_balance(), 50_0000000);

    let too_much = client.try_withdraw(&destination, &51_0000000);
    assert!(too_much.is_err());
}

#[test]
fn policy_validation_rejects_invalid_configuration() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);

    let bad_daily = client.try_configure_policy(
        &100_0000000,
        &50_0000000,
        &THRESHOLD,
        &0u32,
        &24u32,
        &Vec::<Address>::new(&fixture.env),
        &true,
    );
    assert_eq!(bad_daily, Err(Ok(Error::InvalidPolicy)));

    let bad_hours = client.try_configure_policy(
        &PER_TX,
        &DAILY,
        &THRESHOLD,
        &18u32,
        &18u32,
        &Vec::<Address>::new(&fixture.env),
        &true,
    );
    assert_eq!(bad_hours, Err(Ok(Error::InvalidPolicy)));
}

#[test]
fn agent_validation_rejects_owner_and_invalid_limits() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);

    let owner_agent = client.try_set_agent(
        &fixture.owner,
        &10_0000000,
        &20_0000000,
        &true,
        &true,
    );
    assert_eq!(owner_agent, Err(Ok(Error::InvalidPolicy)));

    let agent = Address::generate(&fixture.env);
    let bad_limits = client.try_set_agent(
        &agent,
        &20_0000000,
        &10_0000000,
        &true,
        &true,
    );
    assert_eq!(bad_limits, Err(Ok(Error::InvalidPolicy)));
}

#[test]
fn allocation_splits_with_largest_remainder_and_moves_exact_total() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let token = TokenClient::new(&fixture.env, &fixture.token);
    let operations = Address::generate(&fixture.env);
    let reserve = Address::generate(&fixture.env);
    let taxes = Address::generate(&fixture.env);
    fund(&fixture, 100_0000000);

    let rules = Vec::from_array(
        &fixture.env,
        [
            AllocationRule {
                label: description(&fixture.env, "Operations"),
                destination: operations.clone(),
                bps: 3333,
            },
            AllocationRule {
                label: description(&fixture.env, "Reserve"),
                destination: reserve.clone(),
                bps: 3333,
            },
            AllocationRule {
                label: description(&fixture.env, "Taxes"),
                destination: taxes.clone(),
                bps: 3334,
            },
        ],
    );
    client.set_allocation_rules(&rules);

    let total = 101i128;
    client.execute_allocation(&total, &reference(&fixture.env, 24));

    assert_eq!(token.balance(&operations), 34);
    assert_eq!(token.balance(&reserve), 33);
    assert_eq!(token.balance(&taxes), 34);
    assert_eq!(
        token.balance(&operations) + token.balance(&reserve) + token.balance(&taxes),
        total
    );
    assert_eq!(client.get_balance(), 100_0000000 - total);

    let duplicate = client.try_execute_allocation(&total, &reference(&fixture.env, 24));
    assert_eq!(duplicate, Err(Ok(Error::DuplicatePayment)));
}

#[test]
fn allocation_rules_must_total_one_hundred_percent() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let destination = Address::generate(&fixture.env);

    let rules = Vec::from_array(
        &fixture.env,
        [AllocationRule {
            label: description(&fixture.env, "Operations"),
            destination,
            bps: 5000,
        }],
    );
    let result = client.try_set_allocation_rules(&rules);
    assert_eq!(result, Err(Ok(Error::InvalidAllocation)));
}

#[test]
fn allocation_requires_rules_and_sufficient_balance() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    fund(&fixture, 100_0000000);

    let no_rules = client.try_execute_allocation(
        &10_0000000,
        &reference(&fixture.env, 25),
    );
    assert_eq!(no_rules, Err(Ok(Error::NoAllocationRules)));

    let destination = Address::generate(&fixture.env);
    let rules = Vec::from_array(
        &fixture.env,
        [AllocationRule {
            label: description(&fixture.env, "Operations"),
            destination,
            bps: 10_000,
        }],
    );
    client.set_allocation_rules(&rules);

    let too_much = client.try_execute_allocation(
        &200_0000000,
        &reference(&fixture.env, 26),
    );
    assert_eq!(too_much, Err(Ok(Error::InsufficientBalance)));
}

#[test]
fn allocation_rules_reject_the_treasury_as_a_destination() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    let other = Address::generate(&fixture.env);

    let self_rules = Vec::from_array(
        &fixture.env,
        [
            AllocationRule {
                label: description(&fixture.env, "Treasury"),
                destination: fixture.treasury.clone(),
                bps: 5000,
            },
            AllocationRule {
                label: description(&fixture.env, "Operations"),
                destination: other.clone(),
                bps: 5000,
            },
        ],
    );
    assert_eq!(
        client.try_set_allocation_rules(&self_rules),
        Err(Ok(Error::InvalidAllocation))
    );

    // A pre-existing (legacy) rule set that points at the treasury must also
    // fail at execution time, not silently burn the share.
    let legacy_rules = Vec::from_array(
        &fixture.env,
        [
            AllocationRule {
                label: description(&fixture.env, "Treasury"),
                destination: fixture.treasury.clone(),
                bps: 5000,
            },
            AllocationRule {
                label: description(&fixture.env, "Operations"),
                destination: other,
                bps: 5000,
            },
        ],
    );
    fixture.env.as_contract(&fixture.treasury, || {
        fixture
            .env
            .storage()
            .instance()
            .set(&DataKey::AllocationRules, &legacy_rules);
    });
    fund(&fixture, 10_0000000);

    let executed = client.try_execute_allocation(
        &1_0000000,
        &reference(&fixture.env, 51),
    );
    assert_eq!(executed, Err(Ok(Error::InvalidAllocation)));
}

#[test]
fn executed_reference_ttl_is_renewed_by_the_keeper_entrypoint() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    configure_default(&client, &fixture);
    fund(&fixture, 10_0000000);

    let recipient = Address::generate(&fixture.env);
    let payment_ref = reference(&fixture.env, 41);
    client.pay(
        &fixture.owner,
        &recipient,
        &1_0000000,
        &description(&fixture.env, "First payment"),
        &payment_ref,
    );

    let ref_key = DataKey::ExecutedRef(payment_ref.clone());
    // Advance the ledger far enough that the entry's TTL is still positive but
    // inside the renewal threshold.
    let initial_ttl = fixture.env.as_contract(&fixture.treasury, || {
        fixture.env.storage().persistent().get_ttl(&ref_key)
    });
    assert!(initial_ttl > REF_TTL_THRESHOLD);

    let advance_to = initial_ttl - REF_TTL_THRESHOLD + 1;
    fixture
        .env
        .ledger()
        .set_sequence_number(fixture.env.ledger().sequence() + advance_to);

    let mut refs = Vec::new(&fixture.env);
    refs.push_back(payment_ref.clone());
    // A reference that was never executed must be skipped without panicking.
    refs.push_back(reference(&fixture.env, 99));
    client.renew_executed_refs(&refs);

    let renewed_ttl = fixture.env.as_contract(&fixture.treasury, || {
        fixture.env.storage().persistent().get_ttl(&ref_key)
    });
    assert!(
        renewed_ttl > REF_TTL_THRESHOLD,
        "expected the reference TTL to be renewed, got {renewed_ttl}"
    );
}

#[test]
fn a_replayed_reference_stays_blocked_after_ttl_renewal() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    configure_default(&client, &fixture);
    fund(&fixture, 10_0000000);

    let recipient = Address::generate(&fixture.env);
    let payment_ref = reference(&fixture.env, 42);
    client.pay(
        &fixture.owner,
        &recipient,
        &1_0000000,
        &description(&fixture.env, "First payment"),
        &payment_ref,
    );

    let ref_key = DataKey::ExecutedRef(payment_ref.clone());
    let initial_ttl = fixture.env.as_contract(&fixture.treasury, || {
        fixture.env.storage().persistent().get_ttl(&ref_key)
    });
    let advance_to = initial_ttl - REF_TTL_THRESHOLD + 1;
    fixture
        .env
        .ledger()
        .set_sequence_number(fixture.env.ledger().sequence() + advance_to);

    let mut refs = Vec::new(&fixture.env);
    refs.push_back(payment_ref.clone());
    client.renew_executed_refs(&refs);

    let duplicate = client.try_pay(
        &fixture.owner,
        &recipient,
        &1_0000000,
        &description(&fixture.env, "Replay"),
        &payment_ref,
    );
    assert_eq!(duplicate, Err(Ok(Error::DuplicatePayment)));
    let renewed_ttl = fixture.env.as_contract(&fixture.treasury, || {
        fixture.env.storage().persistent().get_ttl(&ref_key)
    });
    assert!(renewed_ttl > REF_TTL_THRESHOLD);
}

#[test]
fn instance_ttl_can_be_extended_by_anyone() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);

    let initial_ttl = fixture.env.as_contract(&fixture.treasury, || {
        fixture.env.storage().instance().get_ttl()
    });
    let advance_to = initial_ttl - INSTANCE_TTL_THRESHOLD + 1;
    fixture
        .env
        .ledger()
        .set_sequence_number(fixture.env.ledger().sequence() + advance_to);

    client.extend_instance_ttl();
    let renewed_ttl = fixture.env.as_contract(&fixture.treasury, || {
        fixture.env.storage().instance().get_ttl()
    });
    assert!(
        renewed_ttl > INSTANCE_TTL_THRESHOLD,
        "expected the instance TTL to be extended, got {renewed_ttl}"
    );
}

#[test]
#[should_panic]
fn configuration_requires_owner_authorization() {
    let fixture = setup();
    let client = KendaliTreasuryClient::new(&fixture.env, &fixture.treasury);
    fixture.env.mock_auths(&[]);
    client.configure_policy(
        &PER_TX,
        &DAILY,
        &THRESHOLD,
        &0u32,
        &24u32,
        &Vec::<Address>::new(&fixture.env),
        &true,
    );
}
