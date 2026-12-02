"use client";

import { useId, useMemo } from "react";
import { ArrowRight, ArrowUpRight, Check, ChevronDown } from "lucide-react";
import { dinheiro, percentual } from "@/lib/dna";
import { indicadoresPainel, type IndicadorPainel } from "@/lib/indicadores-painel";
import { tarefasPainel } from "@/lib/tarefas-painel";
import { useSistema, type AppContext } from "./context";
import estilos from "./painel-gestao.module.css";

const competencia = new Intl.DateTimeFormat("pt-BR", {
  month: "long", year: "numeric", timeZone: "UTC",
});
const inteiro = new Intl.NumberFormat("pt-BR");
const limiteDeTarefas = 5;

type Tarefa = ReturnType<typeof tarefasPainel>[number];

function TarefaDoMes({
  tarefa, abrir, nomeOperacao,
}: {
  tarefa: Tarefa;
  abrir: AppContext["ir"];
  nomeOperacao?: string;
}) {
  const rotuloAcao = [tarefa.acao, tarefa.titulo, nomeOperacao].filter(Boolean).join(" · ");
  return (
    <li className={estilos.tarefa}>
      <div className={estilos.tarefaTexto}>
        {nomeOperacao && <span className={estilos.origemTarefa}>{nomeOperacao}</span>}
        <div className={estilos.tarefaTitulo}>
          <h3>{tarefa.titulo}</h3>
          {tarefa.prioridade === "urgente" && <span className={estilos.urgente}>Urgente</span>}
        </div>
        <p>{tarefa.detalhe}</p>
      </div>
      <button
        type="button"
        className={estilos.acao}
        aria-label={rotuloAcao}
        onClick={() => abrir(tarefa.aba, tarefa.filtro, tarefa.operacaoId)}
      >
        {tarefa.acao}
        <ArrowRight size={15} aria-hidden="true" />
      </button>
    </li>
  );
}

function valorIndicador({ valor, formato }: IndicadorPainel) {
  if (valor === null) return "—";
  switch (formato) {
    case "moeda": return dinheiro(valor);
    case "percentual": return percentual(valor);
    case "inteiro": return inteiro.format(valor);
  }
}

export function PainelGestao() {
  const { db, mes, restaurante, ir } = useSistema();
  const setor = restaurante.id;
  const tarefas = useMemo(() => tarefasPainel(db, mes, setor), [db, mes, setor]);
  const indicadores = useMemo(() => indicadoresPainel(db, mes, setor), [db, mes, setor]);
  const mesExibido = competencia.format(new Date(`${mes}-01T12:00:00Z`));
  const tarefasRestantes = tarefas.slice(limiteDeTarefas);
  const tituloTarefas = useId();
  const tituloIndicadores = useId();
  const nomes = new Map(db.restaurantes.map(({ id, nome }) => [id, nome]));

  function renderTarefa(tarefa: Tarefa) {
    const nomeOperacao = tarefa.operacaoId && tarefa.operacaoId !== setor
      ? nomes.get(tarefa.operacaoId) : undefined;
    return <TarefaDoMes key={tarefa.id} tarefa={tarefa} abrir={ir} nomeOperacao={nomeOperacao} />;
  }

  return (
    <div className={estilos.painel}>
      <div className={estilos.grade}>
        <section className={estilos.pendencias} aria-labelledby={tituloTarefas}>
          <div className={estilos.cabecalho}>
            <div>
              <h2 id={tituloTarefas}>Tarefas do mês</h2>
              <p className={estilos.competencia}>{mesExibido}</p>
            </div>
            {tarefas.length > 0 && (
              <span className={estilos.total}>
                {tarefas.length} {tarefas.length === 1 ? "pendência" : "pendências"}
              </span>
            )}
          </div>
          {tarefas.length ? (
            <ul className={estilos.listaTarefas}>
              {tarefas.slice(0, limiteDeTarefas).map(renderTarefa)}
            </ul>
          ) : (
            <p className={estilos.semPendencias}><Check size={18} aria-hidden="true" /> Nenhuma pendência identificada nesta competência.</p>
          )}
          {tarefasRestantes.length > 0 && (
            <details className={estilos.maisTarefas} key={`${setor}:${mes}`}>
              <summary>
                <span className={estilos.mostrar}>
                  Ver {tarefasRestantes.length === 1 ? "mais 1 pendência" : `mais ${tarefasRestantes.length} pendências`}
                </span>
                <span className={estilos.recolher}>Mostrar menos</span>
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <ul className={estilos.listaTarefas}>
                {tarefasRestantes.map(renderTarefa)}
              </ul>
            </details>
          )}
        </section>

        <section className={estilos.indicadores} aria-labelledby={tituloIndicadores}>
          <div className={estilos.cabecalho}>
            <h2 id={tituloIndicadores}>Indicadores do mês</h2>
          </div>
          <ul className={estilos.listaIndicadores}>
            {indicadores.map((indicador) => (
              <li key={indicador.id}>
                <button
                  type="button"
                  className={estilos.indicador}
                  data-destaque={indicador.id === "faturamento" && indicador.valor !== null ? "" : undefined}
                  onClick={() => ir(indicador.aba)}
                >
                  <span className={estilos.indicadorRotulo}>{indicador.rotulo}</span>
                  <ArrowUpRight size={15} className={estilos.setaIndicador} aria-hidden="true" />
                  <strong
                    className={estilos.indicadorValor}
                    data-negativo={indicador.valor !== null && indicador.valor < 0 ? "" : undefined}
                    data-pendente={indicador.valor === null ? "" : undefined}
                    aria-hidden={indicador.valor === null || undefined}
                  >
                    {valorIndicador(indicador)}
                  </strong>
                  <span className={estilos.indicadorDetalhe}>{indicador.detalhe}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
