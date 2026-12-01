"use client";
import { preparoPendente } from "./readiness";
import { insumosMes } from "@/lib/v2";
import { baseEfetivaPrecificacao } from "@/lib/base-precificacao";
import { fixosOperacionaisVigentes } from "@/lib/fixos";
import { competenciaAtual } from "@/lib/storage/seed";
import { BasePrecificacao } from "./base-precificacao";
import { ListaPendenciasFicha } from "./pendencias-ficha";
import { Numeric } from "./numeric";
import { useState } from "react";
import { AlertTriangle, Check, Search, TrendingUp } from "lucide-react";
import type { Canal, DNA, Insumo, Produto } from "@/lib/types";
import { pendenciasFicha } from "@/lib/pendencias-ficha";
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
  { id: "prontos", rotulo: "Prontos para precificar" },
] as const;
export function Precos() {
  const { db, dna, restaurante, mes, ir } = useSistema(),
    [canalId, setCanal] = useState("todos"),
    [search, setSearch] = useState(""),
    [status, setStatus] = useState<(typeof filtros)[number]["id"]>("todos");
  const base = baseEfetivaPrecificacao(db, restaurante.id, mes, competenciaAtual());
  const dnaPrecificacao = { ...dna, faturamento: base?.valor ?? 0 };
  const fixosVigentes = fixosOperacionaisVigentes(db, restaurante.id, mes);
  const fixosInformados = !!fixosVigentes || dna.fixos.some(({ id }) => id === "rateio-aluguel");
  const baseEstimada = (base?.modo === "automatica" || base?.modo === "media") &&
    base.meses.some(({ fonte }) => fonte.startsWith("estimativa") || fonte === "substituido");
  const insumos = insumosMes(db, mes);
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
  return (
    <div className="pricing-workspace">
      <BasePrecificacao base={base} />
      {!fixosInformados && (
        <div className="notice warning">
          Cadastre os custos fixos operacionais no DNA para fechar o preço mínimo e a margem gerencial.
        </div>
      )}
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
              <div className="pricing-grid">
                {pendente && <FichaPrecoPendente produto={p} canais={canaisVisiveis} />}
                {canaisVisiveis.map((c) => (
                  <PrecoCard
                    key={c.id} produto={p} canal={c} fichaPendente={pendente} dna={dnaPrecificacao} insumos={insumos}
                    fixosInformados={fixosInformados} baseEstimada={baseEstimada}
                  />
                ))}
              </div>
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
          O preço mínimo é arredondado para cima ao centavo. O percentual de fixos divide os custos mensais
          da operação, incluindo a parcela do aluguel, pelo faturamento mensal de referência da operação.
        </p>
        <code>
          PV = (CMV ingredientes + embalagem aplicada + custo/unidade) ÷ (1 −
          fixos% − variáveis% − impostos% − margem%)
        </code>
        <p>
          A contribuição desconta o custo direto, as taxas e o imposto. A meta se aplica à margem gerencial,
          que também desconta o rateio dos fixos.
        </p>
      </details>
    </div>
  );
}

function FichaPrecoPendente({
  produto,
  canais,
}: {
  produto: Produto;
  canais: Canal[];
}) {
  const { db, mes, ir } = useSistema();
  const insumos = insumosMes(db, mes);
  const porPendencia = new Map<
    string,
    { canais: string[]; pendencias: ReturnType<typeof pendenciasFicha> }
  >();
  for (const canal of canais) {
    const pendencias = pendenciasFicha(produto, insumos, db.receitas, canal);
    const chave = JSON.stringify(pendencias);
    const grupo = porPendencia.get(chave);
    if (grupo) grupo.canais.push(canal.nome);
    else porPendencia.set(chave, { canais: [canal.nome], pendencias });
  }
  const grupos = Array.from(porPendencia.values());

  return (
    <div className="notice warning pricing-pending">
      <span>
        <AlertTriangle size={18} aria-hidden="true" /> Ficha com pendências de custo
      </span>
      <button type="button" className="button" onClick={() => ir("fichas", "pendentes")}>
        Completar ficha
      </button>
      {grupos.some(({ pendencias }) => pendencias.length > 0) && (
        <details className="pricing-pending-details">
          <summary>Ver o que falta</summary>
          {grupos.map((grupo) => (
            <ListaPendenciasFicha
              key={grupo.canais.join(", ")}
              pendencias={grupo.pendencias}
              titulo={grupos.length === 1 ? undefined : grupo.canais.join(", ")}
            />
          ))}
        </details>
      )}
    </div>
  );
}

function PrecoCard({ produto, canal, fichaPendente, dna, insumos, fixosInformados, baseEstimada }: {
  produto: Produto;
  canal: Canal;
  fichaPendente: boolean;
  dna: DNA;
  insumos: Insumo[];
  fixosInformados: boolean;
  baseEstimada: boolean;
}) {
  const { db, atualizar } = useSistema();
  const registro = db.precos.find(
    (p) => p.produto_id === produto.id && p.canal_id === canal.id,
  );
  const precoAtual = registro?.valor ?? (escopoCanal(canal) === "Salão" ? produto.precoCardapio || null : null);
  const [edicao, setEdicao] = useState<string | null>(null);
  const valor = edicao ?? (precoAtual === null ? "" : (precoAtual / 100).toFixed(2).replace(".", ","));
  const precoDigitado = /^\d+(?:[,.]\d+)?$/.test(valor) ? paraCentavos(valor) : null;
  let entrada;
  let erro: string | undefined;
  let pendencias: ReturnType<typeof pendenciasFicha> = [];
  if (!fichaPendente) {
    try {
      entrada = entradaPreco(dna, canal, produto, insumos, db.receitas);
    } catch (e) {
      erro = (e as Error).message;
      pendencias = pendenciasFicha(produto, insumos, db.receitas, canal);
    }
  }
  const baseDisponivel = dna.faturamento > 0;
  const result = entrada && fixosInformados && baseDisponivel ? calcularPrecoDNA(entrada) : null;
  const precoPositivo = precoDigitado !== null && precoDigitado > 0;
  const contrib = entrada && precoPositivo ? calcularContribuicao(entrada, precoDigitado) : null;
  const margens = result && entrada && precoPositivo ? calcularMargens(entrada, precoDigitado) : null;
  const abaixo = precoPositivo && result?.viavel && precoDigitado < result.precoMinimo;
  const inviavel = result?.viavel === false;
  const simulacao = edicao !== null && precoDigitado !== precoAtual;
  const precoMinimo = result?.viavel ? dinheiro(result.precoMinimo) : inviavel ? "Inviável" : "—";

  let situacao = "Informe o preço praticado";
  let situacaoClasse = "pricing-status-pending";
  if (!entrada) situacao = "Custo da ficha pendente";
  else if (!fixosInformados) situacao = "Fixos pendentes";
  else if (!baseDisponivel) situacao = "Base de vendas pendente";
  else if (inviavel) {
    situacao = baseEstimada ? "Inviável na estimativa" : "Meta inviável";
    situacaoClasse = "red";
  } else if (abaixo) {
    situacao = "Abaixo da meta";
    situacaoClasse = "red";
  } else if (margens) {
    situacao = baseEstimada ? "Resultado provisório" : simulacao ? "Meta na simulação" : "Meta atendida";
    if (!baseEstimada && !simulacao) situacaoClasse = "";
  }

  function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (precoDigitado === null || precoDigitado <= 0) return;
    const salvo = atualizar((draft) => {
      const i = draft.precos.findIndex(
        (p) => p.produto_id === produto.id && p.canal_id === canal.id,
      );
      if (i < 0) {
        draft.precos.push({
          id: crypto.randomUUID(),
          restaurante_id: produto.restaurante_id,
          produto_id: produto.id,
          canal_id: canal.id,
          valor: precoDigitado,
        });
      } else {
        draft.precos[i].valor = precoDigitado;
      }
    }, "Preço praticado salvo para este canal e competência.");
    if (salvo) setEdicao(null);
  }
  return (
    <div className={`price-card ${inviavel || abaixo ? "price-danger" : ""}`}>
      <div className="price-channel">
        <h3>{canal.nome}</h3>
        <span className={`pill ${situacaoClasse}`}>{situacao}</span>
      </div>
      <div className="compact-cost">
        <span>Custo direto / porção</span>
        <strong>
          {entrada ? dinheiro(
            Number(entrada.cmvIngredientes) +
              (entrada.embalagem ?? 0) +
              (entrada.custoFixoUnidade ?? 0),
          ) : "—"}
        </strong>
      </div>
      <div className="compact-minimum">
        <span>{baseEstimada ? "Preço mínimo estimado" : "Preço mínimo"}</span>
        <strong>{precoMinimo}</strong>
        {result?.viavel === false && <p className="negative">{result.motivo}</p>}
      </div>
      <form onSubmit={save} className="price-form" data-dirty={precoDigitado !== precoAtual}>
        <Field label={`Preço · ${canal.nome} (R$)`}>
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
            onChange={(e) => setEdicao(e.target.value)}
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
        <span>{entrada ? `Margem gerencial · meta ${percentual(entrada.margem)}` : "Margem gerencial"}</span>
        <strong className={margens ? (abaixo || inviavel ? "negative" : situacaoClasse ? "" : "positive") : "muted"}>
          {margens ? percentual(margens.margem) : "—"}
        </strong>
        {contrib && precoPositivo && (
          <span>Antes dos fixos <b>{percentual(contrib.div(precoDigitado).toNumber())}</b></span>
        )}
      </div>
      {entrada && (
        <details className="pricing-calculation">
          <summary>Ver taxas e rateio dos fixos</summary>
          <dl>
            <div><dt>Taxas do canal</dt><dd>{percentual(entrada.variaveis)}</dd></div>
            <div><dt>Imposto</dt><dd>{percentual(entrada.impostos)}</dd></div>
            <div><dt>Fixos mensais com aluguel rateado</dt><dd>{fixosInformados ? dinheiro(entrada.custosFixosOperacionais) : "Pendentes"}</dd></div>
            <div><dt>Faturamento mensal de referência</dt><dd>{baseDisponivel ? dinheiro(entrada.faturamentoReferencia) : "Pendente"}</dd></div>
            <div><dt>Fixos sobre as vendas</dt><dd>{result ? percentual(entrada.custosFixosOperacionais / entrada.faturamentoReferencia) : "—"}</dd></div>
          </dl>
          {baseEstimada && <p className="muted">O cálculo usa estimativas de vendas. Confira os meses e a cobertura na base de faturamento acima.</p>}
        </details>
      )}
      {erro && (
        <div className="price-warning">
          {pendencias.length ? <ListaPendenciasFicha pendencias={pendencias} limite={3} /> : <p className="negative">{erro}</p>}
        </div>
      )}
      {precoDigitado === 0 && (
        <p className="negative">
          Informe um preço maior que zero para calcular as margens.
        </p>
      )}
    </div>
  );
}
