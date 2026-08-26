export class SpieldSdkError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'SpieldSdkError';
  }
}

export class SpieldValidationError extends SpieldSdkError {
  constructor(message: string, cause?: unknown) {
    super(message, 'validation_error', cause);
    this.name = 'SpieldValidationError';
  }
}

export class SpieldSignerError extends SpieldSdkError {
  constructor(message: string, cause?: unknown) {
    super(message, 'signer_error', cause);
    this.name = 'SpieldSignerError';
  }
}

export class SpieldRpcError extends SpieldSdkError {
  constructor(message: string, cause?: unknown) {
    super(message, 'rpc_error', cause);
    this.name = 'SpieldRpcError';
  }
}

export class SpieldContractError extends SpieldSdkError {
  constructor(message: string, cause?: unknown) {
    super(message, 'contract_error', cause);
    this.name = 'SpieldContractError';
  }
}

export class SpieldConfigurationError extends SpieldSdkError {
  constructor(message: string, cause?: unknown) {
    super(message, 'configuration_error', cause);
    this.name = 'SpieldConfigurationError';
  }
}
