"use client";

import { useState } from "react";
import { dinheiro, paraCentavos } from "@/lib/dna";
import { competenciaAtual } from "@/lib/storage/seed";
import { baseEfetivaPrecificacao, basePrecificacaoSchema, type BasePrecificacao as Registro } from "@/lib/base-precificacao";
import { useSistema } from "./context";
import { Field, Modal, Panel } from "./ui";
import { Numeric } from "./numeric";

const formatoMes = new Intl.DateTimeFormat("pt-BR", { month: "short", year: "numeric", timeZone: "UTC" });
const exibirMes = (mes: string) => formatoMes.format(new Date(`${mes}-01T12:00:00Z`));
const fontes = {
  anotai: "Realizado do Anotaí",
  dre: "Realizado do DRE",
  dna: "Realizado informado no DNA",
  estimativa: "Estimativa por itens vendidos e preços do cardápio",
  estimativa_parcial: "Estimativa por itens vendidos e preços do cardápio · cobertura parcial",
  estimativa_cobertura: "Estimativa sem cobertura integral do salão comprovada",
  substituido: "Substituído pelo menor mês",
};

function Memoria({ meses }: { meses: { competencia: string; valor: number; fonte: keyof typeof fontes }[] }) {
  return (
    <details style={{ marginBlock: 8 }}>
      <summary>Ver meses e fontes do cálculo</summary>
      <ul>
        {meses.map(({ competencia, fonte, valor }) =>
          <li key={competencia}>{exibirMes(competencia)} · {dinheiro(valor)} · {fontes[fonte]}</li>,
        )}
      </ul>
    </details>
  );
}

export function BasePrecificacao() {
  const { db, restaurante, mes, atualizar } = useSistema();
  const base = baseEfetivaPrecificacao(db, restaurante.id, mes, competenciaAtual());
  const [manual, setManual] = useState("");
  const [pendente, setPendente] = useState<Registro | null>(null);
  let valorManual = 0;
  try { valorManual = paraCentavos(manual); } catch { /* entrada incompleta ou inválida */ }
  const registroManual = basePrecificacaoSchema.safeParse({
    restaurante_id: restaurante.id, modo: "manual", valor: valorManual,
  });
  function confirmar() {
    if (!pendente) return;
    const salvou = atualizar((draft) => {
      draft.basesPrecificacao = [
        ...(draft.basesPrecificacao ?? []).filter(({ restaurante_id }) => restaurante_id !== restaurante.id),
        pendente,
      ];
    }, "Base de precificação atualizada.");
    if (salvou) setPendente(null);
  }
  return (
    <Panel title="Base de faturamento para precificação" subtitle={restaurante.nome}>
      {base?.modo === "automatica" ? (
        <>
          <p><strong>{dinheiro(base.valor)}</strong> por mês · média de {base.meses.length} {base.meses.length === 1 ? "mês" : "meses"} com dados</p>
          <p className="muted">Período consultado de {exibirMes(base.inicio)} a {exibirMes(base.fim)}.</p>
          {base.meses.some(({ fonte }) => fonte === "estimativa_parcial") && (
            <p className="muted">A média inclui estimativas com cobertura parcial. Nesses meses, o cálculo usa os itens atribuídos a esta operação no relatório de vendas.</p>
          )}
          <Memoria meses={base.meses} />
        </>
      ) : (
        <>
          {base ? (
            <p><strong>{dinheiro(base.valor)}</strong> por mês · {base.modo === "media" ? `Média de ${base.ano} salva anteriormente` : "Referência manual"}</p>
          ) : (
            <p>Importe as vendas do setor ou registre o faturamento de um mês encerrado para calcular a média automática.</p>
          )}
          {base?.modo === "media" && <Memoria meses={base.meses} />}
          <details>
            <summary>Informar referência manual</summary>
            <p>O app usa esse valor enquanto o período estiver sem dados de vendas da operação.</p>
            <Field label="Faturamento mensal de referência (R$)">
              <Numeric moeda value={manual} min="0.01" step="0.01" onChange={(event) => setManual(event.target.value)} />
            </Field>
            <button type="button" className="button" disabled={!registroManual.success} onClick={() =>
              registroManual.success && setPendente(registroManual.data)}>
              Usar referência manual
            </button>
          </details>
          {base && (
            <button type="button" className="button" onClick={() =>
              setPendente({ modo: "mensal", restaurante_id: restaurante.id })}>
              Remover referência salva
            </button>
          )}
        </>
      )}
      {pendente && (
        <Modal title="Confirmar base de precificação" close={() => setPendente(null)}>
          <p>{pendente.modo === "mensal" ? "Remover a referência salva para" :
            `Usar ${dinheiro(pendente.valor)} como base mensal fixa para`} <strong>{restaurante.nome}</strong>?</p>
          <div className="form-actions">
            <button type="button" className="button" onClick={() => setPendente(null)}>Cancelar</button>
            <button type="button" className="button primary" onClick={confirmar}>Confirmar base</button>
          </div>
        </Modal>
      )}
    </Panel>
  );
}
