"use client";
import { preparoPendente } from "./readiness";
import { insumosMes } from "@/lib/v2";
import { dnaParaPrecificacao } from "@/lib/base-precificacao";
import { competenciaAtual } from "@/lib/storage/seed";
import { BasePrecificacao } from "./base-precificacao";
import { Numeric } from "./numeric";
import { useState } from "react";
import { AlertTriangle, Check, Search, TrendingUp } from "lucide-react";
import type { Canal, DNA, Produto } from "@/lib/types";
import {
  calcularContribuicao,
  calcularMargens,
  calcularPrecoDNA,
  dinheiro,
  entradaPreco,
  escopoCanal,
  paraCentavos,
  percentual,
} from "@/lib/dna";
import { useSistema } from "./context";
import { Empty, Field } from "./ui";

const filtros = [
  { id: "todos", rotulo: "Todos" },
  { id: "pendentes", rotulo: "Fichas pendentes" },
  { id: "prontos", rotulo: "Fichas com custo calculável" },
] as const;
export function Precos() {
  const { db, restaurante, mes, ir, dna } = useSistema(),
    [canalId, setCanal] = useState(
      () =>
        db.canais.find(
          (c) =>
            c.restaurante_id === restaurante.id &&
            c.competencia === mes &&
            escopoCanal(c) === "Salão",
        )?.id ?? "todos",
    ),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState<(typeof filtros)[number]["id"]>("todos");
  const produtos = db.produtos.filter(
      (p) => p.restaurante_id === restaurante.id,
    ),
    canais = db.canais.filter(
      (c) => c.restaurante_id === restaurante.id && c.competencia === mes,
    ),
    selecionado = canais.some((canal) => canal.id === canalId) ? canalId : "todos",
    canaisVisiveis = canais.filter((canal) => selecionado === "todos" || canal.id === selecionado),
    fichas = produtos.map((produto) => ({
      produto,
      pendente: canaisVisiveis.every((canal) => preparoPendente(db, mes, produto, false, canal)),
    })),
    pendentes = fichas.filter((ficha) => ficha.pendente).length,
    totais = {
      todos: fichas.length,
      pendentes,
      prontos: fichas.length - pendentes,
    },
    busca = search.trim().toLocaleLowerCase("pt-BR"),
    filtered = fichas.filter(
      ({ produto, pendente }) =>
        produto.nome.toLocaleLowerCase("pt-BR").includes(busca) &&
        (status === "todos" || pendente === (status === "pendentes")),
    );
  const dnaPrecificacao = dnaParaPrecificacao(db, dna, competenciaAtual());
  return (
    <div className="pricing-workspace">
      <BasePrecificacao />
      <div className="pricing-filters">
        <div className="section-toolbar">
          <label className="search">
            <Search size={18} />
            <input
              aria-label="Buscar produto para precificação"
              placeholder="Buscar ficha…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <select
            aria-label="Filtrar canal de venda"
            value={selecionado}
            onChange={(e) => setCanal(e.target.value)}
          >
            <option value="todos">Todos os canais</option>
            {canais.map((c) => (
              <option key={c.id} value={c.id}>
                {c.nome}
              </option>
            ))}
          </select>
        </div>
        <div
          className="filter-chips"
          role="group"
          aria-label="Situação das fichas"
        >
          {filtros.map(({ id, rotulo }) => (
            <button
              key={id}
              type="button"
              className="button"
              aria-pressed={status === id}
              onClick={() => setStatus(id)}
            >
              {rotulo} <span className="workflow-count">{totais[id]}</span>
            </button>
          ))}
        </div>
      </div>
      {!produtos.length ? (
        <Empty
          title="Sua próxima decisão: um preço com margem"
          description="Cadastre uma ficha técnica para calcular o preço mínimo em cada canal de venda."
          action={
            <button className="button primary" onClick={() => ir("fichas")}>
              Criar ficha técnica
            </button>
          }
        />
      ) : !canais.length ? (
        <Empty
          title="Cadastre um canal de venda"
          description="As taxas do canal são necessárias para calcular o preço."
          action={
            <button className="button primary" onClick={() => ir("canais")}>
              Cadastrar canal
            </button>
          }
        />
      ) : (
        <div className="pricing-products">
          {filtered.map(({ produto: p, pendente }) => (
            <section className="pricing-product" key={p.id}>
              <div className="pricing-heading">
                <span className="ingredient-icon">
                  <TrendingUp size={20} />
                </span>
                <div>
                  <h2>{p.nome}</h2>
                  <p>
                    {p.rendimento} {p.rendimento === 1 ? "porção" : "porções"}{" "}
                    por receita · custos da competência selecionada
                  </p>
                </div>
              </div>
              {pendente ? (
                <div className="notice warning pricing-pending">
                  <span>
                    <AlertTriangle size={18} aria-hidden="true" /> Confira a
                    composição, as quantidades e o preço dos insumos.
                  </span>
                  <button
                    type="button"
                    className="button"
                    onClick={() => ir("fichas", "pendentes")}
                  >
                    Completar ficha
                  </button>
                </div>
              ) : (
                <div className="pricing-grid">
                  {canaisVisiveis.map((c) => (
                    <PrecoCard key={c.id} produto={p} canal={c} dna={dnaPrecificacao} />
                  ))}
                </div>
              )}
            </section>
          ))}
          {!filtered.length && (
            <Empty
              title="Nenhum produto encontrado"
              description="Tente buscar por outro nome."
            />
          )}
        </div>
      )}
      <details className="formula-note">
        <summary>Como o preço mínimo é calculado</summary>
        <p>
          O preço mínimo é arredondado para cima ao centavo. A margem projetada
          considera os fixos uma única vez.
        </p>
        <code>
          PV = (CMV ingredientes + embalagem aplicada + custo/unidade) ÷ (1 −
          fixos% − variáveis% − impostos% − margem%)
        </code>
        <p>
          Margem de contribuição cobre os custos fixos e o lucro. A margem
          líquida gerencial desconta a proporção de fixos sobre a média mensal
          das vendas realizadas da operação nos últimos 12 meses encerrados.
        </p>
      </details>
    </div>
  );
}
function PrecoCard({ produto, canal, dna }: { produto: Produto; canal: Canal; dna: DNA }) {
  const { db, atualizar, restaurante } = useSistema();
  const registro = db.precos.find(
    (p) => p.produto_id === produto.id && p.canal_id === canal.id,
  );
  const precoAtual = registro?.valor ?? (escopoCanal(canal) === "Salão" ? produto.precoCardapio || null : null);
  const [valor, setValor] = useState(() => precoAtual === null ? "" : (precoAtual / 100).toFixed(2).replace(".", ","));
  let entrada;
  try {
    entrada = entradaPreco(
      dna,
      canal,
      produto,
      insumosMes(db, dna.competencia),
      db.receitas,
    );
  } catch (e) {
    return (
      <div className="price-card price-card-error">
        <h3>{canal.nome}</h3>
        <p className="negative">{(e as Error).message}</p>
        <p>Complete a ficha e os preços dos insumos antes de precificar.</p>
        {registro && <p>Preço praticado: {dinheiro(registro.valor)}</p>}
      </div>
    );
  }
  const precoDigitado = /^\d+(?:[,.]\d+)?$/.test(valor) ? paraCentavos(valor) : null;
  const temBase = entrada.faturamentoReferencia > 0;
  const result = calcularPrecoDNA(entrada),
    margens = precoDigitado === null ? null : calcularMargens(entrada, precoDigitado),
    contribuicao = margens ?? (precoDigitado === null ? null : calcularContribuicao(entrada, precoDigitado)),
    abaixo = precoDigitado !== null && precoDigitado > 0 && result.viavel && precoDigitado < result.precoMinimo,
    inviavel = temBase && !result.viavel;
  function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    atualizar((draft) => {
      const i = draft.precos.findIndex(
          (p) => p.produto_id === produto.id && p.canal_id === canal.id,
        ),
        preco = {
          id: registro?.id ?? crypto.randomUUID(),
          restaurante_id: restaurante.id,
          produto_id: produto.id,
          canal_id: canal.id,
          valor: paraCentavos(valor),
        };
      if (i < 0) draft.precos.push(preco);
      else draft.precos[i] = preco;
    }, "Preço praticado salvo para este canal e competência.");
  }
  return (
    <div
      className={`price-card ${inviavel || abaixo ? "price-danger" : ""}`}
      data-dirty={precoDigitado !== precoAtual}
    >
      <div className="price-channel">
        <h3>{canal.nome}</h3>
        <span className={`pill ${inviavel || abaixo ? "red" : ""}`}>
          {!temBase
            ? "Histórico insuficiente"
            : !result.viavel
            ? "Inviável"
            : abaixo
              ? "Abaixo da meta"
              : margens
                ? "Meta atendida"
                : "Informe o preço praticado"}
        </span>
      </div>
      <div className="compact-cost">
        <span>Custo / porção</span>
        <strong>
          {dinheiro(
            Number(entrada.cmvIngredientes) +
              (entrada.embalagem ?? 0) +
              (entrada.custoFixoUnidade ?? 0),
          )}
        </strong>
      </div>
      <div className="compact-minimum">
        <span>Preço mínimo</span>
        <strong>
          {result.viavel ? dinheiro(result.precoMinimo) : temBase ? "Inviável" : "—"}
        </strong>
        {inviavel && !result.viavel && <p className="negative">{result.motivo}</p>}
      </div>
      <form onSubmit={save} className="price-form">
        <Field label="Preço praticado (R$)">
          <Numeric
            aria-label={`Preço praticado de ${produto.nome} em ${canal.nome}`}
            moeda
            min="0.01"
            max="99999999999"
            step="0.01"
            inputMode="decimal"
            required
            placeholder="0,00"
            value={valor}
            onChange={(e) => setValor(e.target.value)}
          />
        </Field>
        <button
          className="button primary save-price"
          type="submit"
          aria-label={`Salvar preço de ${produto.nome} em ${canal.nome}`}
        >
          <Check size={16} aria-hidden="true" /> Salvar
        </button>
      </form>
      <div className="compact-margin">
        <span>Margem líquida projetada · meta {percentual(entrada.margem)}</span>
        <strong
          className={
            margens
              ? margens.margem < entrada.margem
                ? "negative"
                : "positive"
              : "muted"
          }
        >
          {margens ? percentual(margens.margem) : temBase ? "Informe o preço" : "—"}
        </strong>
        {contribuicao && <small>
          Contribuição antes dos fixos · {dinheiro(contribuicao.contribuicao)} ({percentual(contribuicao.contribuicaoPercentual)})
        </small>}
      </div>
      {abaixo && (
        <p className="negative price-warning">
          <AlertTriangle size={15} /> O preço praticado não alcança a meta do
          DNA.
        </p>
      )}
      {registro?.valor === 0 && (
        <p className="negative">
          Informe um preço maior que zero para calcular as margens.
        </p>
      )}
    </div>
  );
}
