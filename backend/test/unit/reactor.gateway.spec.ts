import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { Role, UserStatus } from '@prisma/client';
import { ReactorGateway } from '../../src/reactor/reactor.gateway';
import { UsersService } from '../../src/users/users.service';
import { DEVICE_UPDATE_EVENT } from '../../src/devices/device-update.types';
import { TELEMETRY_EVENT, ALARM_EVENT } from '../../src/common/utils/telemetry-alarm-ws.types';
import type { DeviceWithComputedStatus } from '../../src/devices/devices.service';

describe('ReactorGateway — device:update (F2 + F3)', () => {
  let gateway: ReactorGateway;
  let mockToEmit: jest.Mock;
  let mockTo: jest.Mock;
  let mockServerEmit: jest.Mock;

  const baseUser = {
    id: 'u1',
    email: 'admin@test.com',
    role: Role.ADMIN,
    tenantId: 'tenant-a',
    status: UserStatus.ACTIVE,
    firstName: 'A',
    lastName: 'B',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(async () => {
    mockToEmit = jest.fn();
    mockTo = jest.fn().mockReturnValue({ emit: mockToEmit });
    mockServerEmit = jest.fn();

    const module = await Test.createTestingModule({
      providers: [
        ReactorGateway,
        { provide: JwtService, useValue: { verify: jest.fn() } },
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('secret') } },
        {
          provide: UsersService,
          useValue: { findOne: jest.fn().mockResolvedValue(baseUser) },
        },
      ],
    }).compile();

    gateway = module.get(ReactorGateway);
    gateway['server'] = {
      emit: mockServerEmit,
      to: mockTo,
    } as unknown as ReactorGateway['server'];
  });

  describe('emitDeviceUpdate', () => {
    const devicePayload = {
      deviceId: 'dev-1',
      tenantId: 'tenant-a',
      updatedAt: new Date('2026-07-07T20:00:00.000Z'),
    } as DeviceWithComputedStatus;

    it('no usa server.emit global para device:update', () => {
      gateway.emitDeviceUpdate(devicePayload, 'heartbeat');

      expect(mockServerEmit).not.toHaveBeenCalled();
    });

    it('emite envelope a tenant room y superadmin cuando device tiene tenant', () => {
      gateway.emitDeviceUpdate(devicePayload, 'heartbeat');

      expect(mockTo).toHaveBeenCalledWith('tenant:tenant-a');
      expect(mockTo).toHaveBeenCalledWith('superadmin');
      expect(mockToEmit).toHaveBeenCalledTimes(2);

      const envelope = mockToEmit.mock.calls[0][1];
      expect(envelope).toMatchObject({
        version: 1,
        updatedAt: '2026-07-07T20:00:00.000Z',
        reason: 'heartbeat',
        device: devicePayload,
      });
      expect(mockToEmit).toHaveBeenCalledWith(DEVICE_UPDATE_EVENT, envelope);
    });

    it('incrementa version por deviceId en emisiones sucesivas', () => {
      gateway.emitDeviceUpdate(devicePayload, 'heartbeat');
      gateway.emitDeviceUpdate(devicePayload, 'ota');

      const first = mockToEmit.mock.calls[0][1];
      const second = mockToEmit.mock.calls[2][1];
      expect(first.version).toBe(1);
      expect(second.version).toBe(2);
      expect(second.reason).toBe('ota');
    });

    it('emite solo a superadmin cuando device no tiene tenant', () => {
      const unassigned = {
        ...devicePayload,
        tenantId: null,
        updatedAt: new Date('2026-07-07T21:00:00.000Z'),
      } as DeviceWithComputedStatus;

      gateway.emitDeviceUpdate(unassigned, 'registration');

      expect(mockTo).toHaveBeenCalledTimes(1);
      expect(mockTo).toHaveBeenCalledWith('superadmin');
      expect(mockToEmit).toHaveBeenCalledWith(
        DEVICE_UPDATE_EVENT,
        expect.objectContaining({
          reason: 'registration',
          device: unassigned,
        }),
      );
    });
  });

  describe('emitTelemetry / emitAlarm (F2/F3)', () => {
    const reading = { id: 'r-1', deviceId: 'dev-1' };
    const alarm = { id: 'a-1', deviceId: 'dev-1' };

    it('no usa server.emit global para telemetry ni alarm', () => {
      gateway.emitTelemetry(reading, 'tenant-a');
      gateway.emitAlarm(alarm, 'tenant-a');

      expect(mockServerEmit).not.toHaveBeenCalled();
    });

    it('emitTelemetry con tenant emite a tenant room y superadmin', () => {
      gateway.emitTelemetry(reading, 'tenant-a');

      expect(mockTo).toHaveBeenCalledWith('tenant:tenant-a');
      expect(mockTo).toHaveBeenCalledWith('superadmin');
      expect(mockToEmit).toHaveBeenCalledWith(TELEMETRY_EVENT, reading);
    });

    it('emitTelemetry con tenantId null emite solo a superadmin', () => {
      gateway.emitTelemetry(reading, null);

      expect(mockTo).toHaveBeenCalledTimes(1);
      expect(mockTo).toHaveBeenCalledWith('superadmin');
      expect(mockToEmit).toHaveBeenCalledWith(TELEMETRY_EVENT, reading);
    });

    it('emitAlarm con tenant emite a tenant room y superadmin', () => {
      gateway.emitAlarm(alarm, 'tenant-a');

      expect(mockTo).toHaveBeenCalledWith('tenant:tenant-a');
      expect(mockTo).toHaveBeenCalledWith('superadmin');
      expect(mockToEmit).toHaveBeenCalledWith(ALARM_EVENT, alarm);
    });

    it('emitAlarm con tenantId null emite solo a superadmin', () => {
      gateway.emitAlarm(alarm, null);

      expect(mockTo).toHaveBeenCalledTimes(1);
      expect(mockTo).toHaveBeenCalledWith('superadmin');
      expect(mockToEmit).toHaveBeenCalledWith(ALARM_EVENT, alarm);
    });
  });

  describe('handleConnection — rooms', () => {
    const jwt = { verify: jest.fn().mockReturnValue({ sub: 'u1', type: 'access' }) };
    const users = { findOne: jest.fn() };

    beforeEach(async () => {
      const module = await Test.createTestingModule({
        providers: [
          ReactorGateway,
          { provide: JwtService, useValue: jwt },
          { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('secret') } },
          { provide: UsersService, useValue: users },
        ],
      }).compile();

      gateway = module.get(ReactorGateway);
      gateway['server'] = { emit: mockServerEmit, to: mockTo } as unknown as ReactorGateway['server'];
    });

    function makeClient(overrides: Partial<{ join: jest.Mock; disconnect: jest.Mock; data: object }> = {}) {
      const join = jest.fn().mockResolvedValue(undefined);
      const disconnect = jest.fn();
      return {
        handshake: {
          headers: { cookie: 'auth_access_token=valid' },
        },
        join,
        disconnect,
        data: {},
        ...overrides,
      };
    }

    it('ADMIN con tenant se une a tenant room', async () => {
      users.findOne.mockResolvedValue({ ...baseUser, role: Role.ADMIN, tenantId: 'tenant-a' });
      const client = makeClient();

      await gateway.handleConnection(client as never);

      expect(client.join).toHaveBeenCalledWith('tenant:tenant-a');
      expect(client.disconnect).not.toHaveBeenCalled();
      expect((client.data as { user?: unknown }).user).toBeDefined();
    });

    it('SUPERADMIN se une a superadmin', async () => {
      users.findOne.mockResolvedValue({ ...baseUser, role: Role.SUPERADMIN, tenantId: null });
      const client = makeClient();

      await gateway.handleConnection(client as never);

      expect(client.join).toHaveBeenCalledWith('superadmin');
      expect(client.disconnect).not.toHaveBeenCalled();
    });

    it('ADMIN sin tenant es desconectado', async () => {
      users.findOne.mockResolvedValue({ ...baseUser, role: Role.ADMIN, tenantId: null });
      const client = makeClient();

      await gateway.handleConnection(client as never);

      expect(client.join).not.toHaveBeenCalled();
      expect(client.disconnect).toHaveBeenCalledWith(true);
    });
  });
});
