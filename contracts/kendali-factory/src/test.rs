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
