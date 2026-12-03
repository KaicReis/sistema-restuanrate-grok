"use client";
import { useState, useRef, useEffect } from "react";
import { Numeric } from "./numeric";
import { useSistema } from "./context";
import { calcularCapital, custoDiarioCapital, despesasRecorrentesCapital, type Capital } from "@/lib/capital";
import { montarRelatorio } from "@/lib/relatorios";
import { operacoes } from "@/lib/v2";
import { Panel } from "./ui";
const brl = (n: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    n / 100,
  );
export function CapitalGiro({
  consolidado = false,
}: {
  consolidado?: boolean;
}) {
  const { db, restaurante, mes, atualizar } = useSistema();
  const rows = (consolidado ? operacoes(db) : [restaurante]).map((r) => ({
    r,
    c: db.capitais?.find(
      (c) => c.restaurante_id === r.id && c.competencia === mes,
    ),
  }));
  const [draft, setDraft] = useState<Capital>(
    () =>
      rows[0]?.c ?? {
        restaurante_id: restaurante.id,
        competencia: mes,
        pagamentos: ["Dinheiro/PIX", "Débito", "Crédito", "iFood/delivery"].map(
          (nome) => ({ nome }),
        ),
      },
  );
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(draft);
  const dirty = useRef(false);
  const [pendente, setPendente] = useState(false);
  function persist(next: Capital) {
    dirty.current = !atualizar((d) => {
      d.capitais ??= [];
      const i = d.capitais.findIndex(
        (x) => x.restaurante_id === restaurante.id && x.competencia === mes,
      );
      if (i < 0) d.capitais.push(next);
      else d.capitais[i] = next;
    });
  }
  function flush() {
    if (timer.current) clearTimeout(timer.current);
    if (dirty.current) persist(latest.current);
    setPendente(dirty.current);
  }
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (dirty.current) persist(latest.current);
    },
    [],
  );
  if (consolidado) {
    const results = rows.map(({ r, c }) => {
      const despesas = despesasRecorrentesCapital(db, r.id, mes);
      return {
        r,
        estoqueEstimado: c?.estoqueEstimado,
        result: c ? calcularCapital({
          ...c, fixos: c.fixos ?? despesas.fixos, aluguel: c.aluguel ?? despesas.aluguel,
        }) : null,
      };
    });
    const completo = results.every(
      (x) =>
        x.result?.necessario !== null && x.result?.necessario !== undefined,
    );
    const temEstimativa = results.some(({ estoqueEstimado }) => estoqueEstimado);
    return (
      <Panel title="Capital de giro · A Vila">
        <h2>
          {completo
            ? `${temEstimativa ? "Capital de giro no cenário com estoque estimado" : "Seu capital de giro necessário é"} ${brl(results.reduce((s, x) => s + x.result!.necessario!, 0))}`
            : "Consolidado pendente de preenchimento"}
        </h2>
        {results.map(({ r, result, estoqueEstimado }) => (
          <p key={r.id}>
            {r.nome}:{" "}
            {result?.necessario != null
              ? `${brl(result.necessario)}${estoqueEstimado ? " (estoque estimado)" : ""}`
              : result?.pendentes.join(", ") ||
                "Preencha o capital de giro da operação"}
          </p>
        ))}
      </Panel>
    );
  }
  const c = draft;
  const despesas = despesasRecorrentesCapital(db, restaurante.id, mes);
  const fixos = c.fixos ?? despesas.fixos;
  const aluguel = c.aluguel ?? despesas.aluguel;
  const result = calcularCapital({ ...c, fixos, aluguel });
  const { compras: comprasRegistradas, quantidadeCompras } = montarRelatorio(db, mes, restaurante.id, 1).atual;
  const custoDiarioPreliminar = c.compras === undefined ? custoDiarioCapital({
    compras: comprasRegistradas ?? undefined, fixos, aluguel,
  }) : result.diario;
  function save(next: Capital) {
    setDraft(next);
    latest.current = next;
    dirty.current = true;
    setPendente(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 600);
  }
  const decimal = (v: number) =>
    v.toLocaleString("pt-BR", {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  const dias = (valor: number | null) => valor === null ? "pendente" : `${decimal(valor)} dias`;
  const mix = c.pagamentos.reduce((sum, p) => sum + (p.percentual ?? 0), 0);
  const fields = [
    ["faturamento", "Faturamento médio mensal (R$)", 100],
    ["compras", "Compras mensais de insumos (R$)", 100],
    ["fornecedores", "Prazo médio dos fornecedores (dias)", 1],
    ["estoqueReais", "Estoque médio (R$)", 100],
    ["estoqueDias", "Estoque médio (dias, tem prioridade sobre R$)", 1],
    ["fixos", "Despesas fixas sem aluguel (R$)", 100],
    ["aluguel", "Parte do aluguel rateado (R$)", 100],
    ["reserva", "Reserva de segurança (R$)", 100],
  ] as const;
  return (
    <Panel title="Capital de giro">
      <div
        className={`capital-result ${result.necessario === null ? "notice warning" : "stat"}`}
        data-dirty={pendente}
        role="status"
      >
        {result.necessario === null ? (
          <>Pendente: {result.pendentes.join("; ")}</>
        ) : (
          <h2>
            {c.estoqueEstimado ? "Capital de giro no cenário com estoque estimado" : "O capital de giro necessário é"}{" "}
            {brl(result.necessario)}
          </h2>
        )}
      </div>
      {c.estoqueEstimado && <p className="notice">Estoque estimado para este cenário. Atualize o campo quando tiver o estoque médio conferido.</p>}
      <div className="notice">
        {comprasRegistradas === null ? (
          <p>Sem documentos registrados na aba Compras nesta competência.</p>
        ) : (
          <>
            <p>
              Compras registradas no mês <strong>{brl(comprasRegistradas)}</strong> · {quantidadeCompras}{" "}
              {quantidadeCompras === 1 ? "documento" : "documentos"} na aba Compras.
            </p>
            <p>Confira a cobertura do mês e desconte itens fora da operação ou já incluídos nos fixos.</p>
            {c.compras === undefined && (
              <button type="button" className="button" onClick={() => save({ ...c, compras: comprasRegistradas })}>
                Usar compras registradas
              </button>
            )}
          </>
        )}
        {result.necessario === null && custoDiarioPreliminar !== null && (
          <p>
            Custo diário preliminar <strong>{brl(custoDiarioPreliminar)}</strong> · inclui compras{" "}
            {c.compras === undefined ? "registradas" : "informadas"}, fixos e aluguel.
          </p>
        )}
      </div>
      <p>
        Mês gerencial de 30 dias. Custo diário = (compras + despesas fixas +
        aluguel) / 30. Ciclo = PMR + PME − PMP. Ciclo negativo não exige
        financiamento; a reserva continua incluída.
      </p>
      <div className="form-grid">
        {fields.map(([key, label, factor]) => {
          const referencia = key === "fixos" || key === "aluguel" ? despesas[key] : undefined;
          return <label className="field" key={key}>
            <span>{label}</span>
            <Numeric
              onBlur={flush}
              min="0"
              step="0.01"
              value={c[key] === undefined ? "" : c[key]! / factor}
              placeholder={referencia === undefined ? undefined : brl(referencia)}
              onChange={(e) => {
                const valor = e.target.value === ""
                  ? undefined : Math.round(Number(e.target.value) * factor * 100) / 100;
                const next = { ...c, [key]: valor };
                if (key === "estoqueDias" || key === "estoqueReais") {
                  if (key === "estoqueReais" && c.estoqueEstimado) delete next.estoqueDias;
                  delete next.estoqueEstimado;
                }
                save(next);
              }}
            />
            {referencia !== undefined && c[key] === undefined && (
              <small>{key === "fixos" ? "Valor do DNA mensal" : "Valor do rateio da Vila"}</small>
            )}
          </label>;
        })}
      </div>
      {c.aluguel !== undefined && despesas.aluguel !== undefined && (
        <button className="button" onClick={() => save({ ...c, aluguel: undefined })}>
          Voltar ao aluguel do rateio
        </button>
      )}
      <h3>Mix de recebimentos</h3>
      {c.pagamentos.map((p, i) => (
        <div className="payment-grid" key={p.nome}>
          <strong>{p.nome}</strong>
          {(["percentual", "dias"] as const).map((key) => (
            <label className="field" key={key}>
              <span>{key === "dias" ? "Prazo (dias)" : "Mix (%)"}</span>
              <Numeric
                onBlur={flush}
                min="0"
                max={key === "percentual" ? 100 : undefined}
                step="0.01"
                value={p[key] ?? ""}
                onChange={(e) => {
                  const pagamentos = structuredClone(c.pagamentos);
                  pagamentos[i][key] =
                    e.target.value === "" ? undefined : Number(e.target.value);
                  save({ ...c, pagamentos });
                }}
              />
            </label>
          ))}
        </div>
      ))}
      <p className={Math.abs(mix - 100) > 0.001 ? "negative" : "positive"}>
        Total do mix: {decimal(mix)}%
        {Math.abs(mix - 100) > 0.001 && " · O mix deve somar 100%."}
      </p>
      <p>
        PMR: prazo médio de recebimento · PME: prazo médio de estoque · PMP:
        prazo médio de pagamento. Ciclo financeiro = PMR + PME − PMP.
      </p>
      {[result.pmr, result.pme, result.pmp].some((valor) => valor !== null) && (
        <p>
          PMR {dias(result.pmr)} · PME {dias(result.pme)} · PMP {dias(result.pmp)} · Ciclo {dias(result.ciclo)}
          {result.necessario !== null && result.diario !== null && ` · Custo diário ${brl(result.diario)}`}
        </p>
      )}
      {result.necessario === null && result.necessarioSemReserva !== null && (
        <p>Necessidade antes da reserva <strong>{brl(result.necessarioSemReserva)}</strong></p>
      )}
    </Panel>
  );
}
