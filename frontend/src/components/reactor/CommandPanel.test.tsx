// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandPanel } from './CommandPanel';

const mocks = vi.hoisted(() => ({
  sendCommand: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
}));

vi.mock('@/lib/reactor', () => ({
  sendCommand: mocks.sendCommand,
}));

vi.mock('@/context/ToastContext', () => ({
  useToast: () => ({
    success: mocks.success,
    error: mocks.error,
    warning: mocks.warning,
  }),
}));

const sent = {
  sent: true,
  topic: 'reactor/reactor-001/command',
  command: 'STOP',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolver) => {
    resolve = resolver;
  });
  return { promise, resolve };
}

function stopButton() {
  return screen.getByRole('button', { name: 'Detener' });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('CommandPanel STOP pending', () => {
  it('un doble clic en Detener produce un solo envío', async () => {
    mocks.sendCommand.mockResolvedValue(sent);
    const user = userEvent.setup();
    render(<CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />);

    await user.dblClick(stopButton());

    await waitFor(() => {
      expect(mocks.sendCommand).toHaveBeenCalledTimes(1);
    });
    expect(mocks.sendCommand).toHaveBeenCalledWith('reactor-001', 'stop', undefined);
    expect(stopButton()).toHaveProperty('disabled', true);
  });

  it('IDLE fresco del mismo device libera stopPending', async () => {
    mocks.sendCommand.mockResolvedValue(sent);
    const view = render(
      <CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />,
    );

    fireEvent.click(stopButton());
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(stopButton()).toHaveProperty('disabled', true);

    view.rerender(<CommandPanel deviceId="reactor-001" reactorState="IDLE" />);
    view.rerender(<CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />);

    expect(stopButton()).toHaveProperty('disabled', false);
  });

  it('IDLE stale previo a stopPending no libera la espera', async () => {
    const request = deferred<typeof sent>();
    mocks.sendCommand.mockReturnValue(request.promise);
    const view = render(
      <CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />,
    );

    fireEvent.click(stopButton());
    view.rerender(<CommandPanel deviceId="reactor-001" reactorState="IDLE" />);

    await act(async () => {
      request.resolve(sent);
      await request.promise;
    });
    expect(mocks.success).toHaveBeenCalledTimes(1);
    view.rerender(<CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />);

    expect(stopButton()).toHaveProperty('disabled', true);

    view.rerender(<CommandPanel deviceId="reactor-001" reactorState="IDLE" />);
    view.rerender(<CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />);
    expect(stopButton()).toHaveProperty('disabled', false);
  });

  it('IDLE de otro device no libera el pending original ni bloquea ese otro device', async () => {
    mocks.sendCommand.mockResolvedValue(sent);
    const view = render(
      <CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />,
    );

    fireEvent.click(stopButton());
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1));
    expect(stopButton()).toHaveProperty('disabled', true);

    view.rerender(<CommandPanel deviceId="reactor-002" reactorState="IDLE" />);
    view.rerender(<CommandPanel deviceId="reactor-002" reactorState="PREHEAT" />);
    expect(stopButton()).toHaveProperty('disabled', false);

    view.rerender(<CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />);
    expect(stopButton()).toHaveProperty('disabled', true);
  });

  it('a los 5 s libera el reintento y muestra advertencia', async () => {
    vi.useFakeTimers();
    mocks.sendCommand.mockResolvedValue(sent);
    render(<CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />);

    fireEvent.click(stopButton());
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.success).toHaveBeenCalledTimes(1);
    expect(stopButton()).toHaveProperty('disabled', true);

    act(() => {
      vi.advanceTimersByTime(4_999);
    });
    expect(stopButton()).toHaveProperty('disabled', true);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(stopButton()).toHaveProperty('disabled', false);
    expect(mocks.warning).toHaveBeenCalledTimes(1);
  });

  it('un fallo de envío libera el botón inmediatamente', async () => {
    mocks.sendCommand.mockResolvedValue({
      error: { message: 'broker unavailable' },
    });
    render(<CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />);

    fireEvent.click(stopButton());

    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    expect(stopButton()).toHaveProperty('disabled', false);
  });

  it('unmount limpia el timer pendiente', async () => {
    vi.useFakeTimers();
    mocks.sendCommand.mockResolvedValue(sent);
    const view = render(
      <CommandPanel deviceId="reactor-001" reactorState="PREHEAT" />,
    );

    fireEvent.click(stopButton());
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.success).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    view.unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});
