'use client';

import {
  LineChart, Line, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer,
} from 'recharts';
import type { TelemetryReading } from '@/lib/reactor';

interface Props {
  readings: TelemetryReading[];
}

export function TelemetryChart({ readings }: Props) {
  // Recharts necesita los datos en orden cronológico ascendente
  const data = [...readings].reverse().map((r) => ({
    time: new Date(r.timestamp).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    tempC: r.tempC ?? null,
    pH: r.pH ?? null,
  }));

  if (data.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center text-sm text-slate-400">
        Sin lecturas todavía
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={data} margin={{ top: 4, right: 16, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
        <XAxis
          dataKey="time"
          tick={{ fontSize: 11, fill: '#94a3b8' }}
          tickLine={false}
          interval="preserveStartEnd"
        />
        <YAxis
          yAxisId="temp"
          orientation="left"
          tick={{ fontSize: 11, fill: '#94a3b8' }}
          tickLine={false}
          axisLine={false}
          label={{ value: '°C', angle: -90, position: 'insideLeft', style: { fontSize: 11, fill: '#94a3b8' } }}
        />
        <YAxis
          yAxisId="ph"
          orientation="right"
          domain={[0, 14]}
          tick={{ fontSize: 11, fill: '#94a3b8' }}
          tickLine={false}
          axisLine={false}
          label={{ value: 'pH', angle: 90, position: 'insideRight', style: { fontSize: 11, fill: '#94a3b8' } }}
        />
        <Tooltip
          contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #e2e8f0' }}
          formatter={(value, name) => {
            const v = typeof value === 'number' ? value : null;
            const label = name === 'tempC' ? 'Temperatura' : 'pH';
            return [v != null ? (name === 'tempC' ? `${v.toFixed(1)} °C` : v.toFixed(2)) : '—', label];
          }}
        />
        <Legend
          formatter={(value) => (value === 'tempC' ? 'Temperatura (°C)' : 'pH')}
          iconType="circle"
          iconSize={8}
          wrapperStyle={{ fontSize: 12 }}
        />
        <Line
          yAxisId="temp"
          type="monotone"
          dataKey="tempC"
          stroke="#f97316"
          strokeWidth={2}
          dot={false}
          connectNulls
        />
        <Line
          yAxisId="ph"
          type="monotone"
          dataKey="pH"
          stroke="#3b82f6"
          strokeWidth={2}
          dot={false}
          connectNulls
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
