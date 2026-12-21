#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, symbol_short, Address,
    BytesN, Env, Vec,
};

const INSTANCE_TTL_THRESHOLD: u32 = 17_280;
const INSTANCE_TTL_EXTEND_TO: u32 = 518_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    SaltAlreadyUsed = 1,
    InvalidWasmHash = 2,
    TreasuryAlreadyExists = 3,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    TreasuryWasm,
    Treasury(BytesN<32>),
    /// One treasury per owner. Enforced here so a second deployment for the
    /// same owner can never succeed, even if the app's checks are bypassed.
    OwnerTreasury(Address),
}

#[contract]
pub struct KendaliFactory;

#[contractimpl]
impl KendaliFactory {
    pub fn __constructor(env: Env, admin: Address, treasury_wasm: BytesN<32>) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::TreasuryWasm, &treasury_wasm);
        bump_instance(&env);
    }

    /// Deploys a new treasury instance. The owner must authorize the call, so
    /// nobody can create a treasury that is controlled by somebody else.
    #[allow(clippy::too_many_arguments)]
    pub fn create_treasury(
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
        salt: BytesN<32>,
    ) -> Address {
        owner.require_auth();
        bump_instance(&env);

        let owner_key = DataKey::OwnerTreasury(owner.clone());
        if env.storage().instance().has(&owner_key) {
            panic_with_error!(&env, Error::TreasuryAlreadyExists);
        }

        let salt_key = DataKey::Treasury(salt.clone());
        if env.storage().instance().has(&salt_key) {
            panic_with_error!(&env, Error::SaltAlreadyUsed);
        }

        let wasm_hash: BytesN<32> = env
            .storage()
            .instance()
            .get(&DataKey::TreasuryWasm)
            .expect("factory wasm hash not configured");

        let deployer = env.deployer().with_current_contract(salt.clone());
        let treasury_address = deployer.deployed_address();

        deployer.deploy_contract(
            soroban_sdk::ContractExecutable::Wasm(wasm_hash),
            (
                owner.clone(),
                token,
                per_tx_limit,
                daily_limit,
                approval_threshold,
                start_hour,
                end_hour,
                allowed_recipients,
                active,
            ),
        );

        env.storage().instance().set(&salt_key, &treasury_address);
        env.storage().instance().set(&owner_key, &treasury_address);
        env.events().publish(
            (symbol_short!("create"), owner),
            (salt, treasury_address.clone()),
        );

        treasury_address
    }

    pub fn get_treasury(env: Env, salt: BytesN<32>) -> Option<Address> {
        env.storage().instance().get(&DataKey::Treasury(salt))
    }

    pub fn get_treasury_for_owner(env: Env, owner: Address) -> Option<Address> {
        env.storage().instance().get(&DataKey::OwnerTreasury(owner))
    }

    pub fn get_admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("factory admin not initialized")
    }

    pub fn get_treasury_wasm(env: Env) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&DataKey::TreasuryWasm)
            .expect("factory wasm hash not initialized")
    }

    /// Rotates the Wasm used for future treasuries only. Existing treasuries
    /// are immutable and cannot be upgraded by the factory admin.
    pub fn set_treasury_wasm(env: Env, wasm_hash: BytesN<32>) {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .expect("factory admin not initialized");
        admin.require_auth();
        bump_instance(&env);
        env.storage()
            .instance()
            .set(&DataKey::TreasuryWasm, &wasm_hash);
        env.events()
            .publish((symbol_short!("wasm"), admin), wasm_hash);
    }
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_EXTEND_TO);
}

#[cfg(test)]
mod test;
