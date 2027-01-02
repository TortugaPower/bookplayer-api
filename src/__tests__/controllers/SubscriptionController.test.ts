import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { SubscriptionController } from '../../controllers/SubscriptionController';
import { IRequest, IResponse } from '../../types/http';
import { mockLoggerService } from '../setup';

describe('SubscriptionController.revenuecatWebhook', () => {
  const user = { id_user: 7, email: 'a@test.com', external_id: 'ext-7' };
  let controller: SubscriptionController;
  let parseNewEvent: jest.Mock<(...args: unknown[]) => Promise<unknown>>;
  let handleExpirationEvent: jest.Mock<(...args: unknown[]) => Promise<void>>;

  beforeEach(() => {
    controller = new SubscriptionController();
    parseNewEvent = jest.fn(async () => user);
    handleExpirationEvent = jest.fn(async () => undefined);
    (controller as any)._logger = mockLoggerService;
    (controller as any)._subscriptionService = {
      parseNewEvent,
      invalidateCache: jest.fn(async () => undefined),
    };
    (controller as any)._glacierService = { handleExpirationEvent };
  });

  const post = async (event: object) => {
    const res = { json: jest.fn(), status: jest.fn(() => res) } as any;
    await controller.revenuecatWebhook(
      {
        headers: { authorization: process.env.REVENUECAT_HEADER },
        body: { event },
      } as unknown as IRequest,
      res as IResponse,
    );
    return res;
  };

  it('hands an expiration over with its event', async () => {
    const event = { type: 'EXPIRATION', expiration_reason: 'BILLING_ERROR' };

    const res = await post(event);

    expect(handleExpirationEvent).toHaveBeenCalledWith(user, event);
    expect(res.json).toHaveBeenCalledWith({ success: true });
  });

  // The waits that have run out are looked at on every expiration.
  it('hands over an expiration that matches no account', async () => {
    parseNewEvent.mockResolvedValueOnce(null);
    const event = { type: 'EXPIRATION', expiration_reason: 'UNSUBSCRIBE' };

    await post(event);

    expect(handleExpirationEvent).toHaveBeenCalledWith(null, event);
  });

  it('leaves every other event alone', async () => {
    await post({ type: 'RENEWAL' });

    expect(handleExpirationEvent).not.toHaveBeenCalled();
  });
});
