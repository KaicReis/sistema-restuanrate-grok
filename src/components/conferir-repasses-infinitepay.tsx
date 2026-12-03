"use client";

import { useState } from "react";
import { dinheiro } from "@/lib/dna";
import {
  compararRepassesInfinitePay,
  lerRepassesInfinitePayCsv,
  LIMITE_CSV_REPASSES,
  type CreditoRepasse,
} from "@/lib/repasses-infinitepay";
import { Field } from "./ui";

const rotulos = {
  conciliado: "Conciliado",
  divergente: "Valores diferentes",
  "so-extrato": "Só no extrato",
  "so-relatorio": "Só no relatório",
} as const;

function moeda(centavos: number | null) {
  return centavos === null ? "—" : dinheiro(centavos);
}

export function ConferirRepassesInfinitePay({ creditos, mes }: {
  creditos: readonly CreditoRepasse[];
  mes: string;
}) {
  const [leitura, setLeitura] = useState<{
    conferencia: ReturnType<typeof compararRepassesInfinitePay>;
    naoDepositadas: number;
  } | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");

  async function ler(arquivo?: File) {
    setLeitura(null);
    setErro("");
    if (!arquivo) return;
    setCarregando(true);
    try {
      if (arquivo.size > LIMITE_CSV_REPASSES) throw new Error("Escolha um CSV da InfinitePay de até 5 MB.");
      const relatorio = lerRepassesInfinitePayCsv(await arquivo.text());
      setLeitura({ conferencia: compararRepassesInfinitePay(relatorio, creditos, mes), naoDepositadas: relatorio.naoDepositadas });
    } catch (falha) {
      setErro(falha instanceof Error ? falha.message : "Não foi possível ler o CSV da InfinitePay.");
    } finally {
      setCarregando(false);
    }
  }

  const resultado = leitura?.conferencia;
  return (
    <details className="caixa-calendario">
      <summary>Conferir repasses InfinitePay</summary>
      <p>Selecione o CSV de recebimentos da mesma conta. A conferência usa a data do depósito e o valor recebido. Os valores coincidentes correspondem ao mesmo dinheiro.</p>
      <Field label="CSV de recebimentos InfinitePay">
        <input type="file" accept=".csv,text/csv" disabled={carregando} onChange={(evento) => void ler(evento.target.files?.[0])} />
      </Field>
      {carregando && <p role="status">Conferindo repasses…</p>}
      {erro && <p role="alert" className="notice warning">{erro}</p>}
      {resultado && resultado.dias.length === 0 && <p role="status">Sem repasses para conferir nesta competência.</p>}
      {resultado && resultado.dias.length > 0 && (
        <>
          <p role="status">
            <strong>{resultado.conciliados === resultado.dias.length ? "Repasses conciliados"
              : resultado.conciliados > 0 ? "Conciliação parcial" : "Sem repasses conciliados"}</strong>
            {` · ${resultado.conciliados} de ${resultado.dias.length} datas com valor igual`}
          </p>
          <div className="caixa-tabela">
            <table aria-label="Conferência de repasses por data de depósito">
              <thead><tr><th scope="col">Data do depósito</th><th scope="col">No CSV</th><th scope="col">No extrato</th><th scope="col">Conferência</th></tr></thead>
              <tbody>
                {resultado.dias.map((dia) => (
                  <tr key={dia.data}>
                    <th scope="row">{dia.data.split("-").reverse().join("/")}</th>
                    <td>{moeda(dia.relatorioCentavos)}</td><td>{moeda(dia.extratoCentavos)}</td><td>{rotulos[dia.situacao]}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot><tr><th scope="row">Total na competência</th><td>{moeda(resultado.relatorioCentavos)}</td><td>{moeda(resultado.extratoCentavos)}</td><td /></tr></tfoot>
            </table>
          </div>
        </>
      )}
      {leitura && leitura.naoDepositadas > 0 && <p className="muted">{leitura.naoDepositadas} linhas com outro status ficaram fora da conferência.</p>}
      {resultado && resultado.depositosForaDaCompetencia > 0 && <p className="muted">{resultado.depositosForaDaCompetencia} linhas com depósito fora da competência.</p>}
    </details>
  );
}
