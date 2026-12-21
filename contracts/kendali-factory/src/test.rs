use super::*;
use soroban_sdk::testutils::Address as _;

#[test]
fn factory_stores_admin_and_treasury_wasm() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let wasm = BytesN::from_array(&env, &[7u8; 32]);

    let factory = env.register(KendaliFactory, (admin.clone(), wasm.clone()));
    let client = KendaliFactoryClient::new(&env, &factory);

    assert_eq!(client.get_admin(), admin);
    assert_eq!(client.get_treasury_wasm(), wasm);
}

#[test]
fn factory_can_rotate_wasm_for_future_treasuries() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let first = BytesN::from_array(&env, &[1u8; 32]);
    let second = BytesN::from_array(&env, &[2u8; 32]);

    let factory = env.register(KendaliFactory, (admin, first));
    let client = KendaliFactoryClient::new(&env, &factory);
    client.set_treasury_wasm(&second);

    assert_eq!(client.get_treasury_wasm(), second);
}

#[test]
fn unknown_salt_has_no_treasury() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let wasm = BytesN::from_array(&env, &[3u8; 32]);
    let factory = env.register(KendaliFactory, (admin, wasm));
    let client = KendaliFactoryClient::new(&env, &factory);

    assert!(client
        .get_treasury(&BytesN::from_array(&env, &[9u8; 32]))
        .is_none());
}

#[test]
fn unknown_owner_has_no_treasury() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let wasm = BytesN::from_array(&env, &[3u8; 32]);
    let factory = env.register(KendaliFactory, (admin, wasm));
    let client = KendaliFactoryClient::new(&env, &factory);

    assert!(client
        .get_treasury_for_owner(&Address::generate(&env))
        .is_none());
}

#[test]
fn owner_mapping_is_readable_after_a_treasury_exists() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let wasm = BytesN::from_array(&env, &[3u8; 32]);
    let factory = env.register(KendaliFactory, (admin, wasm));
    let client = KendaliFactoryClient::new(&env, &factory);

    let owner = Address::generate(&env);
    let treasury = Address::generate(&env);
    env.as_contract(&factory, || {
        env.storage()
            .instance()
            .set(&DataKey::OwnerTreasury(owner.clone()), &treasury);
    });

    assert_eq!(client.get_treasury_for_owner(&owner), Some(treasury));
}

#[test]
fn second_treasury_for_the_same_owner_is_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let wasm = BytesN::from_array(&env, &[3u8; 32]);
    let factory = env.register(KendaliFactory, (admin, wasm));
    let client = KendaliFactoryClient::new(&env, &factory);

    let owner = Address::generate(&env);
    let token = Address::generate(&env);
    // Seed the owner mapping the way a successful first deployment would, so
    // the uniqueness guard is exercised without needing a deployable wasm.
    env.as_contract(&factory, || {
        env.storage()
            .instance()
            .set(&DataKey::OwnerTreasury(owner.clone()), &token);
    });

    let result = client.try_create_treasury(
        &owner,
        &token,
        &1_000_0000,
        &5_000_0000,
        &1_000_0000,
        &0u32,
        &24u32,
        &Vec::new(&env),
        &true,
        &BytesN::from_array(&env, &[4u8; 32]),
    );

    assert_eq!(
        result,
        Err(Ok(soroban_sdk::Error::from_contract_error(
            Error::TreasuryAlreadyExists as u32
        )))
    );
}

