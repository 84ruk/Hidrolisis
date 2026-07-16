'use client';

import {
  LineChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer,
} from 'recharts';
import type { TelemetryReading } from '@/lib/reactor';

interface Props {
  readings: TelemetryReading[];
}

/* Tooltip personalizado para el dark theme */
function CustomTooltip({ active, payload, label }: {
  active?: boolean;
  payload?: Array<{ name: string; value: number | null; color: string }>;
  label?: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <div
      className="border border-[#e2e8f0] bg-[#ffffff] px-3 py-2 shadow-sm"
      style={{ borderRadius: '4px' }}
    >
      <p className="mb-1.5 font-mono text-[10px] text-[#64748b]">{label}</p>
      {payload.map((entry) => (
        <p key={entry.name} className="font-mono text-xs" style={{ color: entry.color }}>
          {entry.name === 'tempC'
            ? `Temp: ${entry.value != null ? `${(entry.value as number).toFixed(1)} °C` : '—'}`
            : `pH: ${entry.value != null ? (entry.value as number).toFixed(2) : '—'}`}
        </p>
      ))}
    </div>
  );
}

export function TelemetryChart({ readings }: Props) {
  const data = [...readings].reverse().map((r) => ({
    time: new Date(r.timestamp).toLocaleTimeString('es-MX', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    tempC: r.tempC ?? null,
    pH:    r.pH    ?? null,
  }));

  if (data.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center">
        <span className="font-mono text-xs uppercase tracking-widest text-[#64748b]">
          Sin lecturas todavía
        </span>
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={data} margin={{ top: 4, right: 20, left: 0, bottom: 0 }}>
        <CartesianGrid
          strokeDasharray="1 4"
          stroke="#cbd5e1"
          vertical={false}
        />
        <XAxis
          dataKey="time"
          tick={{ fontSize: 10, fill: '#64748b', fontFamily: 'var(--font-fira-code, monospace)' }}
          tickLine={false}
          axisLine={{ stroke: '#cbd5e1' }}
          interval="preserveStartEnd"
        />
        <YAxis
          yAxisId="temp"
          orientation="left"
          tick={{ fontSize: 10, fill: '#64748b', fontFamily: 'var(--font-fira-code, monospace)' }}
          tickLine={false}
          axisLine={false}
          label={{
            value: '°C',
            angle: -90,
            position: 'insideLeft',
            style: { fontSize: 10, fill: '#475569', fontFamily: 'var(--font-fira-code, monospace)' },
          }}
        />
        <YAxis
          yAxisId="ph"
          orientation="right"
          domain={[0, 14]}
          tick={{ fontSize: 10, fill: '#64748b', fontFamily: 'var(--font-fira-code, monospace)' }}
          tickLine={false}
          axisLine={false}
          label={{
            value: 'pH',
            angle: 90,
            position: 'insideRight',
            style: { fontSize: 10, fill: '#475569', fontFamily: 'var(--font-fira-code, monospace)' },
          }}
        />
        <Tooltip content={<CustomTooltip />} />
        <Legend
          formatter={(value) =>
            value === 'tempC'
              ? <span style={{ fontFamily: 'var(--font-fira-code, monospace)', fontSize: 10, color: '#ea580c' }}>Temperatura (°C)</span>
              : <span style={{ fontFamily: 'var(--font-fira-code, monospace)', fontSize: 10, color: '#0d9488' }}>pH</span>
          }
          iconType="circle"
          iconSize={6}
        />
        {/* Temperatura — naranja */}
        <Line
          yAxisId="temp"
          type="monotone"
          dataKey="tempC"
          stroke="#ea580c"
          strokeWidth={1.5}
          dot={false}
          connectNulls
          activeDot={{ r: 3, fill: '#ea580c', strokeWidth: 0 }}
        />
        {/* pH — teal acento marca */}
        <Line
          yAxisId="ph"
          type="monotone"
          dataKey="pH"
          stroke="#0d9488"
          strokeWidth={1.5}
          dot={false}
          connectNulls
          activeDot={{ r: 3, fill: '#0d9488', strokeWidth: 0 }}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
