import { PerDeviceAsyncQueue } from '../../src/common/per-device-async-queue';

describe('PerDeviceAsyncQueue (T047)', () => {
  it('serializa trabajos del mismo deviceId', async () => {
    const q = new PerDeviceAsyncQueue();
    const order: number[] = [];

    const a = q.enqueue('d1', async () => {
      order.push(1);
      await new Promise((r) => setTimeout(r, 20));
      order.push(2);
    });
    const b = q.enqueue('d1', async () => {
      order.push(3);
    });

    await Promise.all([a, b]);
    expect(order).toEqual([1, 2, 3]);
  });

  it('permite paralelismo entre deviceIds distintos', async () => {
    const q = new PerDeviceAsyncQueue();
    let concurrent = 0;
    let maxConcurrent = 0;

    const work = async () => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((r) => setTimeout(r, 30));
      concurrent -= 1;
    };

    await Promise.all([q.enqueue('a', work), q.enqueue('b', work)]);
    expect(maxConcurrent).toBe(2);
  });

  it('un error no bloquea el siguiente trabajo', async () => {
    const q = new PerDeviceAsyncQueue();
    const first = q.enqueue('d1', async () => {
      throw new Error('boom');
    });
    await expect(first).rejects.toThrow('boom');

    const second = await q.enqueue('d1', async () => 'ok');
    expect(second).toBe('ok');
  });
});
