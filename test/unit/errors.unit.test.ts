import { describe, expect, it } from 'vitest';
import {
  SpieldContractError,
  SpieldRpcError,
  SpieldSdkError,
  SpieldSignerError,
  SpieldValidationError,
} from '../../src/errors';

describe('SpieldSdkError', () => {
  it('sets name, message, and code correctly', () => {
    const err = new SpieldSdkError('base error', 'base_code');
    expect(err.name).toBe('SpieldSdkError');
    expect(err.message).toBe('base error');
    expect(err.code).toBe('base_code');
    expect(err.cause).toBeUndefined();
  });

  it('stores an optional cause', () => {
    const cause = new Error('root cause');
    const err = new SpieldSdkError('wrapped', 'wrapped_code', cause);
    expect(err.cause).toBe(cause);
  });

  it('is an instance of Error', () => {
    expect(new SpieldSdkError('msg', 'code')).toBeInstanceOf(Error);
  });
});

describe('SpieldValidationError', () => {
  it('has correct name and code', () => {
    const err = new SpieldValidationError('bad input');
    expect(err.name).toBe('SpieldValidationError');
    expect(err.code).toBe('validation_error');
  });

  it('is a subclass of SpieldSdkError and Error', () => {
    const err = new SpieldValidationError('msg');
    expect(err).toBeInstanceOf(SpieldSdkError);
    expect(err).toBeInstanceOf(Error);
  });

  it('stores optional cause', () => {
    const cause = { field: 'amount' };
    const err = new SpieldValidationError('msg', cause);
    expect(err.cause).toBe(cause);
  });
});

describe('SpieldSignerError', () => {
  it('has correct name and code', () => {
    const err = new SpieldSignerError('no freighter');
    expect(err.name).toBe('SpieldSignerError');
    expect(err.code).toBe('signer_error');
  });

  it('is a subclass of SpieldSdkError', () => {
    expect(new SpieldSignerError('msg')).toBeInstanceOf(SpieldSdkError);
  });
});

describe('SpieldRpcError', () => {
  it('has correct name and code', () => {
    const err = new SpieldRpcError('rpc failed');
    expect(err.name).toBe('SpieldRpcError');
    expect(err.code).toBe('rpc_error');
  });

  it('is a subclass of SpieldSdkError', () => {
    expect(new SpieldRpcError('msg')).toBeInstanceOf(SpieldSdkError);
  });
});

describe('SpieldContractError', () => {
  it('has correct name and code', () => {
    const err = new SpieldContractError('contract failed');
    expect(err.name).toBe('SpieldContractError');
    expect(err.code).toBe('contract_error');
  });

  it('is a subclass of SpieldSdkError', () => {
    expect(new SpieldContractError('msg')).toBeInstanceOf(SpieldSdkError);
  });
});

describe('error hierarchy – instanceof checks', () => {
  it('each subclass is an instance of its ancestors', () => {
    const types = [
      new SpieldValidationError('v'),
      new SpieldSignerError('s'),
      new SpieldRpcError('r'),
      new SpieldContractError('c'),
    ];
    for (const e of types) {
      expect(e).toBeInstanceOf(SpieldSdkError);
      expect(e).toBeInstanceOf(Error);
    }
  });

  it('distinct error classes are NOT instanceof each other', () => {
    expect(new SpieldValidationError('v')).not.toBeInstanceOf(SpieldSignerError);
    expect(new SpieldRpcError('r')).not.toBeInstanceOf(SpieldContractError);
  });
});
