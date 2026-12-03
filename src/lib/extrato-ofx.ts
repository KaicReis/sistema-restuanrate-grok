import Decimal from "decimal.js";
import { categoriasCaixa, LIMITE_CENTAVOS_CAIXA, type MovimentoCaixa } from "./fluxo-caixa";
import { chaveFiscal, registrarPagamentoCompra, resumoCompra, type Compra } from "./purchases";
import type { Database } from "./types";

export const LIMITE_ARQUIVO_OFX = 5 * 1024 * 1024;

export interface DebitoOfx {
  id: string;
  data: string;
  descricao: string;
  valorCentavos: number;
}

export type CategoriaDebitoOfx = (typeof categoriasCaixa.saida)[number];
export type CreditoInfinitePayOfx = DebitoOfx;
export type SelecaoDebitoOfx = DebitoOfx & (
  | { categoria: CategoriaDebitoOfx; compraId?: never }
  | { compraId: string; categoria?: never }
);
type SugestaoCompraOfx = {
  compra: Compra;
  motivo: "mesmo-dia" | "fornecedor";
  pago: boolean;
};

const idOfx = /^ofx-[a-f0-9]{64}$/;
const diaEmMs = 86_400_000;
const termosGenericos = new Set([
  "ALIMENTOS", "BRASIL", "CIA", "COMERCIAL", "COMERCIO", "DISTRIBUIDORA", "FORNECEDOR",
  "INDUSTRIA", "PAGAMENTO", "PRODUTOS", "SERVICOS", "SUPERMERCADO", "SUPERMERCADOS",
]);

function normalizar(texto: string) {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
}

const entidadesOfx: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodificarOfx(bytes: ArrayBuffer) {
  try {
    // Alguns bancos declaram CHARSET 1252 mesmo quando exportam em UTF-8.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function campo(ofx: string, tag: string) {
  const texto = ofx.match(new RegExp(`<${tag}\\s*>([^<]*)`, "i"))?.[1]?.trim() ?? "";
  return texto.replace(/&(amp|lt|gt|quot|apos);/g, (_, nome: string) => entidadesOfx[nome]);
}

function centavos(valor: string) {
  const partes = /^([+-]?)(\d{1,12})(?:[.,](\d{1,2})0*)?$/.exec(valor);
  if (!partes) return null;
  const total = Number(partes[2]) * 100 + Number((partes[3] ?? "").padEnd(2, "0"));
  if (total > LIMITE_CENTAVOS_CAIXA) return null;
  return partes[1] === "-" ? -total : total;
}

function diaOfx(valor: string) {
  const partes = /^(\d{4})(\d{2})(\d{2})(?=\d|\[|$)/.exec(valor);
  if (!partes) return null;
  const dia = partes.slice(1).join("-");
  const data = new Date(dia);
  return !Number.isNaN(data.valueOf()) && data.toISOString().slice(0, 10) === dia ? dia : null;
}

export async function lerDebitosOfx(ofx: string) {
  const contas = [...ofx.matchAll(/<STMTRS\s*>([\s\S]*?)<\/STMTRS\s*>/gi)];
  if (!/<OFX\s*>/i.test(ofx) || !contas.length)
    throw new Error("Escolha um extrato OFX de conta bancária.");
  const instituicao = campo(ofx, "FID") || campo(ofx, "ORG");
  const porId = new Map<string, { movimento: DebitoOfx; credito: boolean }>();
  let incompletos = 0;
  let linhas = 0;
  for (const [, bloco] of contas) {
    if (campo(bloco, "CURDEF").toUpperCase() !== "BRL")
      throw new Error("O extrato precisa indicar reais (BRL).");
    const dadosConta = bloco.match(/<BANKACCTFROM\s*>([\s\S]*?)<\/BANKACCTFROM\s*>/i)?.[1] ?? "";
    const banco = campo(dadosConta, "BANKID") || instituicao;
    const conta = campo(dadosConta, "ACCTID");
    if (!banco || !conta)
      throw new Error("O arquivo não identifica a instituição e a conta. Exporte o OFX original pelo banco.");
    const agencia = campo(dadosConta, "BRANCHID");
    for (const [, linha] of bloco.matchAll(/<STMTTRN\s*>([\s\S]*?)<\/STMTTRN\s*>/gi)) {
      if (++linhas > 5000) throw new Error("O arquivo tem mais de 5.000 movimentos. Exporte um período menor.");
      const valor = centavos(campo(linha, "TRNAMT"));
      if (valor === null) { incompletos++; continue; }
      const nome = campo(linha, "NAME");
      const memo = campo(linha, "MEMO");
      const credito = valor > 0;
      if (valor === 0 || (credito && (
        campo(linha, "TRNTYPE").toUpperCase() !== "CREDIT" ||
        normalizar(nome) !== "VENDAS" || normalizar(memo) !== "DEPOSITO INFINITEPAY"
      ))) continue;
      const data = diaOfx(campo(linha, "DTPOSTED"));
      const fitid = campo(linha, "FITID");
      if (!data || !fitid) { incompletos++; continue; }
      const chave = JSON.stringify([banco.toUpperCase(), agencia, conta, fitid]);
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(chave));
      const id = "ofx-" + Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
      const partes = [nome, memo].filter(Boolean);
      const descricao = ([...new Set(partes)].join(" · ") || "Débito do extrato")
        .replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 180).trimEnd() || "Débito do extrato";
      const valorCentavos = Math.abs(valor);
      const anterior = porId.get(id);
      if (anterior && (anterior.credito !== credito ||
          anterior.movimento.data !== data || anterior.movimento.valorCentavos !== valorCentavos))
        throw new Error("O OFX tem um mesmo identificador com data ou valor diferente.");
      if (!anterior) porId.set(id, { movimento: { id, data, descricao, valorCentavos }, credito });
    }
  }
  const debitos: DebitoOfx[] = [];
  const creditosInfinitePay: CreditoInfinitePayOfx[] = [];
  for (const { movimento, credito } of porId.values()) {
    (credito ? creditosInfinitePay : debitos).push(movimento);
  }
  return { debitos, incompletos, ...(creditosInfinitePay.length > 0 && { creditosInfinitePay }) };
}

export function movimentosPorIdOfx(movimentos: readonly MovimentoCaixa[]) {
  const mapa = new Map<string, MovimentoCaixa>();
  for (const movimento of movimentos) {
    mapa.set(movimento.id, movimento);
    if (movimento.extratoOfxId) mapa.set(movimento.extratoOfxId, movimento);
  }
  return mapa;
}

function identificaFornecedor(descricao: string, compra: Compra) {
  const emitente = compra.emitente?.replace(/\D/g, "");
  const cnpj = emitente?.length === 14 ? emitente : chaveFiscal(compra)?.slice(6, 20);
  const cnpjs = descricao.match(/(?<!\d)\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?!\d)/g) ?? [];
  if (cnpj && cnpjs.some((cnpjDebito) => cnpjDebito.replace(/\D/g, "") === cnpj)) return true;

  const nome = normalizar(compra.fornecedor).replace(/(?: (?:LTDA|EIRELI|EPP|ME|SA|S A))+$/, "");
  if (/NAO (?:IDENTIFICAD[AO]|INFORMAD[AO])/.test(nome)) return false;
  return nome.split(" ").some((termo) => termo.length >= 5 && !termosGenericos.has(termo)) &&
    ` ${normalizar(descricao)} `.includes(` ${nome} `);
}

export function sugerirComprasOfx(db: Database, operacao: string, debitos: readonly DebitoOfx[]) {
  const movimentos = db.movimentosCaixa ?? [];
  const importados = movimentosPorIdOfx(movimentos);
  const movimentosCompra = new Map(movimentos.flatMap((m) => m.compra_id ? [[m.compra_id, m] as const] : []));
  const pagosPorDiaEValor = new Map<string, MovimentoCaixa[]>();
  for (const movimento of movimentos) {
    if (movimento.tipo !== "saida" || movimento.situacao !== "realizado") continue;
    const chave = `${movimento.data}:${movimento.valorCentavos}`;
    const pagos = pagosPorDiaEValor.get(chave) ?? [];
    pagos.push(movimento);
    pagosPorDiaEValor.set(chave, pagos);
  }
  const porValor = new Map<number, { compra: Compra; movimento?: MovimentoCaixa }[]>();
  for (const compra of db.compras ?? []) {
    if (compra.restaurante_id !== operacao) continue;
    const movimento = movimentosCompra.get(compra.id);
    if (movimento?.extratoOfxId) continue;
    const valor = new Decimal(resumoCompra(compra).total).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    if (movimento && movimento.valorCentavos !== valor) continue;
    const mesmoValor = porValor.get(valor) ?? [];
    mesmoValor.push({ compra, movimento });
    porValor.set(valor, mesmoValor);
  }

  const candidatos = new Map<string, SugestaoCompraOfx[]>();
  const quantidadePorCompra = new Map<string, number>();
  const ambiguos = new Set<string>();
  for (const debito of debitos) {
    if (importados.has(debito.id) || /^VENDAS GUARDADAS\b/.test(normalizar(debito.descricao))) continue;
    const opcoes: SugestaoCompraOfx[] = [];
    for (const { compra, movimento } of porValor.get(debito.valorCentavos) ?? []) {
      const pago = movimento?.situacao === "realizado";
      const mesmoDia = (pago ? movimento.data : compra.data) === debito.data;
      const dias = (Date.parse(debito.data) - Date.parse(compra.data)) / diaEmMs;
      const mesmoFornecedor = !pago && dias > 0 && dias <= 7 && identificaFornecedor(debito.descricao, compra);
      if (!mesmoDia && !mesmoFornecedor) continue;
      opcoes.push({ compra, motivo: mesmoDia ? "mesmo-dia" : "fornecedor", pago });
      quantidadePorCompra.set(compra.id, (quantidadePorCompra.get(compra.id) ?? 0) + 1);
    }
    if (opcoes.length) candidatos.set(debito.id, opcoes);
    if (opcoes.length === 1 && pagosPorDiaEValor.get(`${debito.data}:${debito.valorCentavos}`)
      ?.some((movimento) => movimento.compra_id !== opcoes[0].compra.id)) ambiguos.add(debito.id);
  }

  const sugestoes = new Map<string, SugestaoCompraOfx>();
  for (const [id, opcoes] of candidatos) {
    if (opcoes.length === 1 && quantidadePorCompra.get(opcoes[0].compra.id) === 1 && !ambiguos.has(id))
      sugestoes.set(id, opcoes[0]);
    else ambiguos.add(id);
  }
  return { sugestoes, ambiguos };
}

export function importarDebitosOfx(
  db: Database,
  operacao: string,
  mes: string,
  hoje: string,
  selecionados: readonly SelecaoDebitoOfx[],
  debitosRevisados: readonly DebitoOfx[] = selecionados,
) {
  if (!db.restaurantes.some((r) => r.id === operacao && !r.grupo && r.id !== "a-vila"))
    throw new Error("Selecione a operação que pagou os débitos.");
  if (!selecionados.length) return;
  const movimentos = db.movimentosCaixa ?? [];
  const ids = new Set(movimentosPorIdOfx(movimentos).keys());
  const comCompra = selecionados.some((d) => d.compraId !== undefined);
  const { sugestoes } = comCompra ? sugerirComprasOfx(db, operacao, debitosRevisados) : { sugestoes: null };
  const revisados = new Map(debitosRevisados.map((debito) => [debito.id, debito]));
  const compras = new Set<string>();
  for (const debito of selecionados) {
    if (!debito.data.startsWith(`${mes}-`) || debito.data > hoje ||
        !Number.isSafeInteger(debito.valorCentavos) || debito.valorCentavos <= 0 ||
        debito.valorCentavos > LIMITE_CENTAVOS_CAIXA ||
        (debito.compraId === undefined && !categoriasCaixa.saida.some((c) => c === debito.categoria)))
      throw new Error("Confira a competência, a data e a categoria dos débitos.");
    if (ids.has(debito.id))
      throw new Error("Um débito selecionado já está no fluxo. Revise o extrato.");
    ids.add(debito.id);

    if (debito.compraId !== undefined) {
      const revisado = revisados.get(debito.id);
      if (!idOfx.test(debito.id) || revisado?.valorCentavos !== debito.valorCentavos ||
          revisado.data !== debito.data || sugestoes?.get(debito.id)?.compra.id !== debito.compraId ||
          compras.has(debito.compraId))
        throw new Error("O vínculo sugerido mudou ou há mais de uma correspondência. Revise a compra antes de confirmar.");
      compras.add(debito.compraId);
    }
  }

  const rascunho = { ...db, movimentosCaixa: movimentos.map((movimento) => ({ ...movimento })) };
  for (const { compraId, id, data, descricao, valorCentavos, categoria } of selecionados) {
    if (compraId !== undefined) {
      registrarPagamentoCompra(rascunho, compraId, data, hoje);
      const pagamento = rascunho.movimentosCaixa.find((m) => m.compra_id === compraId);
      if (!pagamento || pagamento.data !== data || pagamento.valorCentavos !== valorCentavos)
        throw new Error("O pagamento da compra não coincide com o débito do extrato.");
      pagamento.extratoOfxId = id;
    } else {
      rascunho.movimentosCaixa.push({
        id, data, descricao, valorCentavos, categoria,
        restaurante_id: operacao, tipo: "saida", situacao: "realizado",
      });
    }
  }
  db.movimentosCaixa = rascunho.movimentosCaixa;
}
