"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Select } from "@/components/ui/select";
import { computeLoadProgress, type CompletedSetRecord } from "@/lib/workout/evolution";
import { formatDecimalInput, formatKg } from "@/lib/workout/parse-number";

function formatDateLabel(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "UTC", day: "2-digit", month: "short" }).format(
    new Date(Date.UTC(y, m - 1, d))
  );
}

function formatDelta(delta: number): string {
  const rounded = Math.round(delta * 100) / 100;
  if (rounded === 0) return "sem variação";
  return `${rounded > 0 ? "+" : "−"}${formatKg(Math.abs(rounded))}`;
}

/**
 * Evolução de carga por exercício: seletor de exercício + linha com a carga
 * do exercício em cada treino concluído (um ponto por treino, não por
 * série), e um resumo primeira carga → carga atual.
 */
export function LoadProgressChart({
  exercises,
  records,
}: {
  exercises: { id: string; name: string }[];
  records: CompletedSetRecord[];
}) {
  const [selectedId, setSelectedId] = useState(exercises[0]?.id ?? "");

  const points = useMemo(() => computeLoadProgress(records, selectedId), [records, selectedId]);

  if (exercises.length === 0) {
    return <p className="text-sm text-muted-foreground">Ainda não há treinos concluídos com carga registrada.</p>;
  }

  const chartData = points.map((p) => ({ label: formatDateLabel(p.sessionDate), loadKg: p.loadKg }));
  const first = points[0];
  const last = points[points.length - 1];

  return (
    <div className="flex flex-col gap-3">
      <Select value={selectedId} onChange={(e) => setSelectedId(e.target.value)}>
        {exercises.map((ex) => (
          <option key={ex.id} value={ex.id}>
            {ex.name}
          </option>
        ))}
      </Select>

      {first && last && (
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="rounded-xl bg-secondary/40 p-2">
            <p className="text-[11px] text-muted-foreground">Primeira</p>
            <p className="text-sm font-semibold tabular-nums">{formatKg(first.loadKg)}</p>
          </div>
          <div className="rounded-xl bg-secondary/40 p-2">
            <p className="text-[11px] text-muted-foreground">Atual</p>
            <p className="text-sm font-semibold tabular-nums">{formatKg(last.loadKg)}</p>
          </div>
          <div className="rounded-xl bg-secondary/40 p-2">
            <p className="text-[11px] text-muted-foreground">Variação</p>
            <p className="text-sm font-semibold tabular-nums">{formatDelta(last.loadKg - first.loadKg)}</p>
          </div>
        </div>
      )}

      {chartData.length < 2 ? (
        <p className="text-sm text-muted-foreground">
          Ainda só tem {chartData.length === 0 ? "nenhum" : "um"} treino concluído com esse exercício — faça mais
          sessões pra ver a evolução.
        </p>
      ) : (
        <div className="h-56 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: -16 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="label"
                tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                tickLine={false}
                axisLine={{ stroke: "var(--border)" }}
              />
              <YAxis
                tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                tickLine={false}
                axisLine={false}
                width={40}
                tickFormatter={(v: number) => formatDecimalInput(v)}
              />
              <Tooltip
                contentStyle={{ background: "var(--card)", border: "1px solid var(--border)", borderRadius: 12, fontSize: 12 }}
                labelStyle={{ color: "var(--foreground)" }}
                formatter={(value) => [formatKg(Number(value)), "Carga do exercício"]}
              />
              <Line
                type="monotone"
                dataKey="loadKg"
                stroke="var(--primary)"
                strokeWidth={2}
                dot={{ fill: "var(--primary)", r: 3 }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
