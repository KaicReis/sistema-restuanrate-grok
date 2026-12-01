"use client";

import { baseAnualRealizada, competenciasEncerradasBaseAnual } from "@/lib/base-precificacao";
import { dinheiro } from "@/lib/dna";
import { competenciaAtual } from "@/lib/storage/seed";
import { useSistema } from "./context";
import { Panel } from "./ui";

const formatoMes = new Intl.DateTimeFormat("pt-BR", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const exibirMes = (mes: string) => formatoMes.format(new Date(`${mes}-01T12:00:00Z`));

const fontes = {
  anotai: "Pedidos conciliados no Anotaí",
  dre: "Receita após abatimentos do DRE",
  dna: "Faturamento realizado no DNA",
};

export function BasePrecificacao() {
  const { db, restaurante, mes } = useSistema();
  const mesAtual = competenciaAtual();
  const encerradas = competenciasEncerradasBaseAnual(mes, mesAtual);
  const base = baseAnualRealizada(db, restaurante.id, mes, mesAtual);
  const mesesApurados = new Map(base?.meses.map((item) => [item.competencia, item]));
  const apurados = mesesApurados.size;
  const pendentes = encerradas.length - apurados;
  const inicio = encerradas[0];
  const fim = encerradas.at(-1);

  return (
    <Panel
      title="Base de faturamento para precificação"
      subtitle={`${restaurante.nome} · ${exibirMes(mes)}`}
    >
      <p>
        <strong>{base ? dinheiro(base.valor) : "Base pendente"}</strong>
        {" · Média mensal dos últimos 12 meses encerrados"}
      </p>
      <p className="muted">
        A média usa as receitas realizadas completas da própria operação,
        nos meses encerrados antes da competência selecionada e do mês atual.
        Estimativas e o total consolidado da Vila ficam fora do cálculo.
      </p>
      {inicio && fim ? (
        <>
          <p>
            <strong>{apurados} de {encerradas.length}</strong> meses elegíveis com receita apurada
            {pendentes > 0 && ` · ${pendentes} ${pendentes === 1 ? "mês sem receita completa" : "meses sem receita completa"}`}
          </p>
          <details>
            <summary>Consultar meses e fontes</summary>
            <p>Período de {exibirMes(inicio)} a {exibirMes(fim)}.</p>
            <ul>
              {encerradas.map((competencia) => {
                const apurado = mesesApurados.get(competencia);
                return (
                  <li key={competencia}>
                    {exibirMes(competencia)}{" · "}
                    {apurado ? `${dinheiro(apurado.valor)} · ${fontes[apurado.fonte]}` : "Receita realizada completa pendente"}
                  </li>
                );
              })}
            </ul>
          </details>
          {!base && (
            <p className="notice warning">
              A margem projetada e o preço sugerido aguardam a receita de um mês elegível.
            </p>
          )}
          {base?.valor === 0 && (
            <p className="notice warning">
              A margem projetada e o preço sugerido precisam de uma média superior a zero.
            </p>
          )}
        </>
      ) : (
        <p className="notice warning">
          Sem meses elegíveis para a competência selecionada.
        </p>
      )}
    </Panel>
  );
}
