import { categoriasCaixa, LIMITE_CENTAVOS_CAIXA } from "./fluxo-caixa";
import type { Database } from "./types";

export const LIMITE_ARQUIVO_OFX = 5 * 1024 * 1024;

export interface DebitoOfx {
  id: string;
  data: string;
  descricao: string;
  valorCentavos: number;
}

export type CategoriaDebitoOfx = (typeof categoriasCaixa.saida)[number];

const entidadesOfx: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export function decodificarOfx(bytes: ArrayBuffer) {
  const cabecalho = new TextDecoder("windows-1252").decode(bytes.slice(0, 1024));
  if (/(?:CHARSET:\s*(?:1252|ISO-8859-1)|encoding=["'](?:windows-1252|ISO-8859-1)["'])/i.test(cabecalho))
    return new TextDecoder("windows-1252").decode(bytes);
  try {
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
  const porId = new Map<string, DebitoOfx>();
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
      if (valor >= 0) continue;
      const data = diaOfx(campo(linha, "DTPOSTED"));
      const fitid = campo(linha, "FITID");
      if (!data || !fitid) { incompletos++; continue; }
      const chave = JSON.stringify([banco.toUpperCase(), agencia, conta, fitid]);
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(chave));
      const id = "ofx-" + Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, "0")).join("");
      const partes = [campo(linha, "NAME"), campo(linha, "MEMO")].filter(Boolean);
      const descricao = ([...new Set(partes)].join(" · ") || "Débito do extrato")
        .replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, 180).trimEnd() || "Débito do extrato";
      const anterior = porId.get(id);
      if (anterior && (anterior.data !== data || anterior.valorCentavos !== -valor))
        throw new Error("O OFX tem um mesmo identificador com data ou valor diferente.");
      if (!anterior) porId.set(id, { id, data, descricao, valorCentavos: -valor });
    }
  }
  return { debitos: [...porId.values()], incompletos };
}

export function importarDebitosOfx(
  db: Database,
  operacao: string,
  mes: string,
  hoje: string,
  selecionados: readonly (DebitoOfx & { categoria: CategoriaDebitoOfx })[],
) {
  if (!db.restaurantes.some((r) => r.id === operacao && !r.grupo && r.id !== "a-vila"))
    throw new Error("Selecione a operação que pagou os débitos.");
  const ids = new Set((db.movimentosCaixa ?? []).map((m) => m.id));
  for (const debito of selecionados) {
    if (!debito.data.startsWith(`${mes}-`) || debito.data > hoje ||
      !categoriasCaixa.saida.some((c) => c === debito.categoria))
      throw new Error("Confira a competência, a data e a categoria dos débitos.");
    if (ids.has(debito.id))
      throw new Error("Um débito selecionado já está no fluxo. Revise o extrato.");
    ids.add(debito.id);
  }
  (db.movimentosCaixa ??= []).push(...selecionados.map((debito) => ({
    ...debito,
    restaurante_id: operacao,
    tipo: "saida" as const,
    situacao: "realizado" as const,
  })));
}
