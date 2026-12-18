/**
 * Typed SDK client for DeliveryContract
 */

import * as DeliveryTypes from '../types/delivery.types';
import { ContractInvokeOptions } from '../types/common.types';
import { ContractInvoker, address, bool, map, string, symbol, u32, u64 } from './invoker';

export class DeliveryClient {
  private readonly invoker: ContractInvoker;
  private identityInvoker?: ContractInvoker;

  constructor(contractId: string, options: ContractInvokeOptions = {}) {
    this.invoker = new ContractInvoker(contractId, options);
    if (options.identityContractId) {
      this.identityInvoker = new ContractInvoker(options.identityContractId, options);
    }
  }

  /**
   * Initialize the delivery contract with escrow and identity contract addresses.
   *
   * Initialization and integration configuration are submitted as two separate
   * transactions. This method is resumable: it queries the current contract
   * state first so that a retry after a partial failure (e.g. the second
   * transaction failing) does not re-invoke `init` and hit `AlreadyInitialized`.
   */
  async init(
    escrowContractId: string,
    identityContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = options?.sourceAccount;
    if (!admin) {
      throw new Error('Delivery initialization requires options.sourceAccount as admin');
    }
    this.identityInvoker = new ContractInvoker(identityContractId, options);

    const status = await this.getInitializationStatus(options);

    if (!status.initialized) {
      await this.invoker.call('init', [address(admin), address(escrowContractId)], options);
    }

    if (!status.identityConfigured) {
      await this.invoker.call(
        'set_identity_reputation_contract',
        [address(admin), address(identityContractId)],
        options
      );
    }
  }

  /**
   * Query the current initialization state of the delivery contract so that
   * initialization can be resumed without redeploying or reinitializing.
   */
  async getInitializationStatus(
    options?: ContractInvokeOptions
  ): Promise<DeliveryTypes.DeliveryInitializationStatus> {
    const escrowContract = await this.getEscrowContract(options);
    const identityContract = await this.getIdentityReputationContract(options);
    return {
      initialized: escrowContract !== null,
      escrowContract,
      identityConfigured: identityContract !== null,
      identityContract,
    };
  }

  /**
   * Resume integration configuration after a partial initialization. Safe to
   * call repeatedly; only submits `set_identity_reputation_contract` when the
   * identity contract is not yet wired.
   */
  async configureIdentityReputationContract(
    identityContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = options?.sourceAccount;
    if (!admin) {
      throw new Error('configureIdentityReputationContract requires options.sourceAccount as admin');
    }
    this.identityInvoker = new ContractInvoker(identityContractId, options);
    const status = await this.getInitializationStatus(options);
    if (status.identityConfigured) {
      return;
    }
    await this.invoker.call(
      'set_identity_reputation_contract',
      [address(admin), address(identityContractId)],
      options
    );
  }

  /**
   * Set the identity reputation contract address (admin only)
   */
  async setIdentityReputationContract(
    identityContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = options?.sourceAccount;
    if (!admin) {
      throw new Error('setIdentityReputationContract requires options.sourceAccount as admin');
    }
    this.identityInvoker = new ContractInvoker(identityContractId, options);
    await this.invoker.call(
      'set_identity_reputation_contract',
      [address(admin), address(identityContractId)],
      options
    );
  }

  /**
   * Set the escrow contract address (admin only)
   */
  async setEscrowContract(
    escrowContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = options?.sourceAccount;
    if (!admin) {
      throw new Error('setEscrowContract requires options.sourceAccount as admin');
    }
    await this.invoker.call(
      'set_escrow_contract',
      [address(admin), address(escrowContractId)],
      options
    );
  }

  async confirmEscrowContract(options?: ContractInvokeOptions): Promise<void> {
    await this.invoker.call('confirm_escrow_contract', [], options);
  }

  /**
   * Create a new delivery
   */
  async createDelivery(
    params: DeliveryTypes.CreateDeliveryParams,
    options?: ContractInvokeOptions
  ): Promise<bigint> {
    const metadata = encodeDeliveryMetadata(params.deliveryId, params.metadata);
    return BigInt(String(await this.invoker.call('create_delivery', [address(params.sender), address(params.recipient), metadata], options)));
  }

  /**
   * Create multiple deliveries in a single batch
   */
  async createDeliveriesBatch(
    params: DeliveryTypes.CreateDeliveriesBatchParams,
    options?: ContractInvokeOptions
  ): Promise<bigint[]> {
    const metadatas = params.deliveries.map((delivery) =>
      encodeDeliveryMetadata(delivery.deliveryId, delivery.metadata)
    );
    const result = await this.invoker.call(
      'create_deliveries_batch',
      [address(params.sender), address(params.recipient), metadatas],
      options
    );
    return decodeIds(result);
  }

  /**
   * Assign a driver to a delivery
   */
  async assignDriver(
    params: DeliveryTypes.AssignDriverParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('assign_driver', [address(params.caller), u64(params.deliveryId), address(params.driver)], options);
  }

  /**
   * Confirm that a delivery has been completed
   */
  async confirmDelivery(
    params: DeliveryTypes.ConfirmDeliveryParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('confirm_delivery', [address(params.caller), u64(params.deliveryId)], options);
  }

  /**
   * Cancel a delivery
   */
  async cancelDelivery(
    params: DeliveryTypes.CancelDeliveryParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('cancel_delivery', [address(params.caller), u64(params.deliveryId)], options);
  }

  /**
   * Reclaim a delivery whose underlying escrow has expired. Invokes the
   * escrow contract's `reclaim_expired_escrow` and, on success, transitions
   * the local delivery record to Cancelled. Callable by anyone once the
   * escrow is eligible for reclaim (no caller authorization is required by
   * the contract).
   */
  async reclaimDeliveryExpiredEscrow(
    deliveryId: bigint,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('reclaim_delivery_expired_escrow', [u64(deliveryId)], options);
  }

  /**
   * Mark a delivery as in transit
   */
  async markInTransit(
    params: DeliveryTypes.MarkInTransitParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    await this.invoker.call('mark_in_transit', [address(params.caller), u64(params.deliveryId)], options);
  }

  /**
   * Update metadata for a Pending delivery. Only the original sender may call
   * this, and only while the delivery is still in the Pending state.
   */
  async updateDeliveryMetadata(
    params: DeliveryTypes.UpdateDeliveryMetadataParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const metadata = encodeDeliveryMetadata(params.deliveryId, params.metadata);
    await this.invoker.call(
      'update_delivery_metadata',
      [address(params.sender), u64(params.deliveryId), metadata],
      options
    );
  }

  /**
   * Mark a delivery `Disputed` to mirror an administrator escrow freeze.
   *
   * **Peer-only.** The contract accepts this call only when `caller` is the
   * configured escrow contract (normally invoked contract-to-contract from
   * the escrow freeze path); any other caller is rejected with
   * `Unauthorized`. Exposed for integration automation, simulation and
   * tests. Valid from `Pending`, `Active`, `InTransit` and `Delivered`; a
   * delivery that is already `Disputed` is left unchanged, and any other
   * state is rejected with `InvalidState`.
   */
  async syncDisputeFromEscrow(
    params: DeliveryTypes.SyncDisputeFromEscrowParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    assertContractCaller('syncDisputeFromEscrow', params.caller);
    await this.invoker.call(
      'sync_dispute_from_escrow',
      [address(params.caller), address(params.reporter), u64(params.deliveryId)],
      options
    );
  }

  /**
   * Move a delivery from `Disputed` to `Resolved`.
   *
   * **Peer-only.** The contract accepts this call only when `caller` is the
   * configured dispute resolution contract (invoked when a verdict is
   * executed); any other caller is rejected with `Unauthorized`. Also
   * rejected while the escrow is paused, and with `InvalidState` when the
   * delivery is not `Disputed`.
   */
  async resolveDispute(
    params: DeliveryTypes.ResolveDeliveryDisputeParams,
    options?: ContractInvokeOptions
  ): Promise<void> {
    assertContractCaller('resolveDispute', params.caller);
    await this.invoker.call(
      'resolve_dispute',
      [address(params.caller), u64(params.deliveryId)],
      options
    );
  }

  /**
   * Get a delivery record
   */
  async getDelivery(deliveryId: bigint, options?: ContractInvokeOptions): Promise<DeliveryTypes.DeliveryRecord> {
    return decodeDelivery(await this.invoker.call('get_delivery', [u64(deliveryId)], options));
  }

  /**
   * Get the escrow contract address
   */
  async getEscrowContract(options?: ContractInvokeOptions): Promise<string | null> {
    return decodeOptional(await this.invoker.call('get_escrow_contract', [], options));
  }

  /**
   * Get the identity reputation contract address
   */
  async getIdentityReputationContract(options?: ContractInvokeOptions): Promise<string | null> {
    return decodeOptional(await this.invoker.call('get_identity_reputation_contract', [], options));
  }

  /**
   * Set the dispute resolution contract address (admin only).
   */
  async setDisputeResolutionContract(
    disputeResolutionContractId: string,
    options?: ContractInvokeOptions
  ): Promise<void> {
    const admin = options?.sourceAccount;
    if (!admin) {
      throw new Error('setDisputeResolutionContract requires options.sourceAccount as admin');
    }
    await this.invoker.call(
      'set_dispute_resolution_contract',
      [address(admin), address(disputeResolutionContractId)],
      options
    );
  }

  /**
   * Get the dispute resolution contract address
   */
  async getDisputeResolutionContract(options?: ContractInvokeOptions): Promise<string | null> {
    return decodeOptional(await this.invoker.call('get_dispute_resolution_contract', [], options));
  }

  /**
   * Pause the contract (admin only)
   */
  async pause(options?: ContractInvokeOptions): Promise<void> {
    const admin = options?.sourceAccount;
    if (!admin) {
      throw new Error('pause requires options.sourceAccount as admin');
    }
    await this.invoker.call('pause', [address(admin)], options);
  }

  /**
   * Unpause the contract (admin only)
   */
  async unpause(options?: ContractInvokeOptions): Promise<void> {
    const admin = options?.sourceAccount;
    if (!admin) {
      throw new Error('unpause requires options.sourceAccount as admin');
    }
    await this.invoker.call('unpause', [address(admin)], options);
  }

  /**
   * Check if the contract is paused
   */
  async isPaused(options?: ContractInvokeOptions): Promise<boolean> {
    return Boolean(await this.invoker.call('is_paused', [], options));
  }

  /**
   * Get the admin address
   */
  async getAdmin(options?: ContractInvokeOptions): Promise<string> {
    return String(await this.invoker.call('get_admin', [], options));
  }

  /**
   * Get the total number of deliveries
   */
  async getDeliveryCount(options?: ContractInvokeOptions): Promise<bigint> {
    return BigInt(String(await this.invoker.call('get_delivery_count', [], options)));
  }

  /**
   * Get deliveries by sender
   */
  async getDeliveriesBySender(
    sender: string,
    options?: ContractInvokeOptions
  ): Promise<bigint[]> {
    return decodeIds(await this.invoker.call('get_deliveries_by_sender', [address(sender)], options));
  }

  /**
   * Get deliveries by recipient
   */
  async getDeliveriesByRecipient(
    recipient: string,
    options?: ContractInvokeOptions
  ): Promise<bigint[]> {
    return decodeIds(await this.invoker.call('get_deliveries_by_recipient', [address(recipient)], options));
  }

  /**
   * Get deliveries by driver
   */
  async getDeliveriesByDriver(
    driver: string,
    options?: ContractInvokeOptions
  ): Promise<bigint[]> {
    return decodeIds(await this.invoker.call('get_deliveries_by_driver', [address(driver)], options));
  }

  /**
   * Get deliveries by status
   */
  async getDeliveriesByStatus(
    status: DeliveryTypes.DeliveryStatus,
    options?: ContractInvokeOptions
  ): Promise<bigint[]> {
    return decodeIds(await this.invoker.call('get_deliveries_by_status', [u32(status)], options));
  }

  /**
   * Get the identity invoker if configured
   */
  getIdentityInvoker(): ContractInvoker | undefined {
    return this.identityInvoker;
  }
}

function encodeDeliveryMetadata(deliveryId: bigint, metadata: DeliveryTypes.DeliveryMetadata): unknown {
  return map([
    ['delivery_id', u64(deliveryId)],
    ['sender', address(metadata.sender)],
    ['recipient', address(metadata.recipient)],
    ['driver', metadata.driver ? address(metadata.driver) : address('')],
    ['description', string(metadata.description)],
    ['weight', u64(metadata.weight)],
    ['value', u64(metadata.value)],
    ['currency', symbol(metadata.currency)],
    ['is_fragile', bool(metadata.isFragile)],
    ['requires_signature', bool(metadata.requiresSignature)],
  ]);
}

function decodeDelivery(raw: unknown): DeliveryTypes.DeliveryRecord {
  const record = raw as Record<string, unknown>;
  return {
    id: BigInt(String(record.id ?? 0)),
    sender: String(record.sender ?? ''),
    recipient: String(record.recipient ?? ''),
    driver: record.driver ? String(record.driver) : null,
    status: Number(record.status ?? 0) as DeliveryTypes.DeliveryStatus,
    metadata: record.metadata as DeliveryTypes.DeliveryMetadata,
    createdAt: BigInt(String(record.created_at ?? 0)),
    updatedAt: BigInt(String(record.updated_at ?? 0)),
  };
}

function decodeOptional(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  return String(raw);
}

function decodeIds(raw: unknown): bigint[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.map((id) => BigInt(String(id)));
}

function assertContractCaller(method: string, caller: string): void {
  if (!caller) {
    throw new Error(`${method} requires a contract caller address`);
  }
}
