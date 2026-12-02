import { describe, it, expect } from 'vitest';
import { PayUProvider } from '../../src/modules/payments/providers/payu/payu.provider';
import { PayUHashService } from '../../src/modules/payments/providers/payu/payu.hash';
import { AppError } from '../../src/shared/errors/app-error';

describe('PayUProvider', () => {
  const sampleInput = {
    merchantTransactionId: 'OLX_20261202_TEST01',
    amount: 99,
    currency: 'INR',
    productInfo: '7 Days Boost',
    customerName: 'Rahul',
    customerEmail: 'rahul@example.com',
    customerPhone: '9999999999',
    successUrl: 'https://olx.bnorbit.tech/api/v1/payments/payu/success',
    failureUrl: 'https://olx.bnorbit.tech/api/v1/payments/payu/failure',
    udf1: 'order_123',
    udf2: 'listing_456',
    udf3: 'LISTING_BOOST',
    udf4: 'boost_7_days',
    udf5: 'user_789',
  };

  it('rejects placeholder PayU key or salt instead of redirecting to PayU gateway', async () => {
    const provider = new PayUProvider({
      merchantKey: 'payu_merchant_key_placeholder',
      merchantSalt: 'payu_merchant_salt_placeholder',
      baseUrl: 'https://test.payu.in',
    });

    await expect(provider.createPayment(sampleInput)).rejects.toMatchObject({
      statusCode: 503,
      code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
    });
  });

  it('rejects empty PayU credentials with AppError', async () => {
    const provider = new PayUProvider({
      merchantKey: '   ',
      merchantSalt: 'eCwWELxi',
      baseUrl: 'https://test.payu.in',
    });

    await expect(provider.createPayment(sampleInput)).rejects.toBeInstanceOf(AppError);
  });

  it('builds signed PayU checkout params when valid credentials are configured', async () => {
    const provider = new PayUProvider({
      merchantKey: 'gtKFFx',
      merchantSalt: 'eCwWELxi',
      baseUrl: 'https://test.payu.in/',
    });

    const result = await provider.createPayment(sampleInput);

    expect(result.checkoutUrl).toBe('https://test.payu.in/_payment');
    expect(result.checkoutParams.key).toBe('gtKFFx');
    expect(result.checkoutParams.amount).toBe('99.00');
    expect(result.checkoutParams.surl).toBe('https://olx.bnorbit.tech/api/v1/payments/payu/success');
    expect(result.checkoutParams.hash).toBe(
      PayUHashService.generatePaymentHash({
        key: 'gtKFFx',
        txnid: 'OLX_20261202_TEST01',
        amount: '99.00',
        productinfo: '7 Days Boost',
        firstname: 'Rahul',
        email: 'rahul@example.com',
        udf1: 'order_123',
        udf2: 'listing_456',
        udf3: 'LISTING_BOOST',
        udf4: 'boost_7_days',
        udf5: 'user_789',
        salt: 'eCwWELxi',
      })
    );
  });
});
