import { describe, expect, it } from 'vitest';
import {
  evaluatePlaceOrderGate,
  isExplicitYes,
  type PendingConfirmationState,
} from './confirmation-gate.js';

const basePending: PendingConfirmationState = {
  confirmationId: '11111111-1111-1111-1111-111111111111',
  total: 450,
  requiresHighValueConfirm: false,
  yesCount: 0,
};

describe('confirmation gate (code-enforced place_order block)', () => {
  it('detects unambiguous explicit yes messages only', () => {
    expect(isExplicitYes('yes')).toBe(true);
    expect(isExplicitYes('Yes, please!')).toBe(true);
    expect(isExplicitYes('Confirm order')).toBe(true);
    expect(isExplicitYes('go ahead and place it')).toBe(true);
    expect(isExplicitYes('yep')).toBe(true);
    expect(isExplicitYes('haan')).toBe(true);

    // Must NOT treat edits, questions, negatives, or order requests as "yes"
    expect(isExplicitYes('no')).toBe(false);
    expect(isExplicitYes('maybe later')).toBe(false);
    expect(isExplicitYes('yes but make it two')).toBe(false);
    expect(isExplicitYes('yes, change the address')).toBe(false);
    expect(isExplicitYes('order chicken biryani')).toBe(false);
    expect(isExplicitYes('add one more dosa')).toBe(false);
    expect(isExplicitYes('wait, hold on')).toBe(false);
  });

  it('blocks place_order when latest user message did not say yes', () => {
    const d = evaluatePlaceOrderGate({
      latestUserMessage: 'sounds interesting, tell me the ETA',
      pending: basePending,
      requestedConfirmationId: basePending.confirmationId,
      previewCalledThisTurn: false,
      cartChangedThisTurn: false,
      confirmHighValue: false,
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe('USER_CONFIRMATION_REQUIRED');
  });

  it('blocks place_order in the same turn as preview_order', () => {
    const d = evaluatePlaceOrderGate({
      latestUserMessage: 'yes',
      pending: basePending,
      requestedConfirmationId: basePending.confirmationId,
      previewCalledThisTurn: true,
      cartChangedThisTurn: false,
      confirmHighValue: false,
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe('PREVIEW_BEFORE_ORDER_REQUIRED');
  });

  it('cancels confirmation and blocks place_order when cart changed in the turn', () => {
    const d = evaluatePlaceOrderGate({
      latestUserMessage: 'yes',
      pending: basePending,
      requestedConfirmationId: basePending.confirmationId,
      previewCalledThisTurn: false,
      cartChangedThisTurn: true,
      confirmHighValue: false,
    });
    expect(d.allowed).toBe(false);
    expect(d.code).toBe('CONFIRMATION_CANCELLED_BY_CART_CHANGE');
  });

  it('blocks place_order when no preview exists or confirmationId mismatches', () => {
    expect(
      evaluatePlaceOrderGate({
        latestUserMessage: 'yes',
        pending: null,
        requestedConfirmationId: basePending.confirmationId,
        previewCalledThisTurn: false,
        cartChangedThisTurn: false,
        confirmHighValue: false,
      }).allowed,
    ).toBe(false);

    const mismatch = evaluatePlaceOrderGate({
      latestUserMessage: 'yes',
      pending: basePending,
      requestedConfirmationId: '22222222-2222-2222-2222-222222222222',
      previewCalledThisTurn: false,
      cartChangedThisTurn: false,
      confirmHighValue: false,
    });
    expect(mismatch.allowed).toBe(false);
    expect(mismatch.code).toBe('CONFIRMATION_ID_MISMATCH');
  });

  it('allows normal order when preview was shown previously and user sends new yes', () => {
    const d = evaluatePlaceOrderGate({
      latestUserMessage: 'yes, please place it',
      pending: basePending,
      requestedConfirmationId: basePending.confirmationId,
      previewCalledThisTurn: false,
      cartChangedThisTurn: false,
      confirmHighValue: false,
    });
    expect(d.allowed).toBe(true);
  });

  it('requires TWO distinct explicit yes messages for totals > ₹2,000', () => {
    const hvFirst: PendingConfirmationState = {
      confirmationId: '33333333-3333-3333-3333-333333333333',
      total: 2450,
      requiresHighValueConfirm: true,
      yesCount: 0,
    };
    const firstTry = evaluatePlaceOrderGate({
      latestUserMessage: 'yes',
      pending: hvFirst,
      requestedConfirmationId: hvFirst.confirmationId,
      previewCalledThisTurn: false,
      cartChangedThisTurn: false,
      confirmHighValue: true,
    });
    expect(firstTry.allowed).toBe(false);
    expect(firstTry.code).toBe('HIGH_VALUE_SECOND_CONFIRM_REQUIRED');

    const hvSecond: PendingConfirmationState = { ...hvFirst, yesCount: 1 };
    const secondTry = evaluatePlaceOrderGate({
      latestUserMessage: 'yes, confirm order',
      pending: hvSecond,
      requestedConfirmationId: hvSecond.confirmationId,
      previewCalledThisTurn: false,
      cartChangedThisTurn: false,
      confirmHighValue: true,
    });
    expect(secondTry.allowed).toBe(true);
  });
});
