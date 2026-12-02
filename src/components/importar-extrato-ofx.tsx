"use client";

import { useState, type FormEvent } from "react";
import { dinheiro } from "@/lib/dna";
import {
  decodificarOfx,
  importarDebitosOfx,
  lerDebitosOfx,
  LIMITE_ARQUIVO_OFX,
  type CategoriaDebitoOfx,
} from "@/lib/extrato-ofx";
import { categoriasCaixa, dataAtualCaixa } from "@/lib/fluxo-caixa";
import type { Restaurante } from "@/lib/types";
import { useSistema } from "./context";
import { Field, Modal } from "./ui";

export function ImportarExtratoOfx({ operacoes, fechar }: { operacoes: Restaurante[]; fechar: () => void }) {
  const { db, mes, atualizar } = useSistema();
  const [operacao, setOperacao] = useState(operacoes.length === 1 ? operacoes[0].id : "");
  const [extrato, setExtrato] = useState<Awaited<ReturnType<typeof lerDebitosOfx>> | null>(null);
  const [categorias, setCategorias] = useState<Record<string, CategoriaDebitoOfx | "">>({});
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  const hoje = dataAtualCaixa();
  const debitos = extrato?.debitos.filter((d) => d.data.startsWith(`${mes}-`) && d.data <= hoje) ?? [];
  const existentes = new Map((db.movimentosCaixa ?? []).map((m) => [m.id, m]));
  const parecidos = new Map<string, string[]>();
  for (const movimento of db.movimentosCaixa ?? []) {
    if (movimento.tipo !== "saida" || !movimento.data.startsWith(`${mes}-`)) continue;
    const chave = `${movimento.data}:${movimento.valorCentavos}`;
    parecidos.set(chave, [...(parecidos.get(chave) ?? []), movimento.descricao]);
  }
  const selecionados = debitos.flatMap((debito) => {
    const categoria = categorias[debito.id];
    return categoria && !existentes.has(debito.id) ? [{ ...debito, categoria }] : [];
  });

  async function ler(arquivo?: File) {
    setExtrato(null);
    setCategorias({});
    setErro("");
    if (!arquivo) return;
    setCarregando(true);
    try {
      if (arquivo.size > LIMITE_ARQUIVO_OFX) throw new Error("Escolha um extrato OFX de até 5 MB.");
      setExtrato(await lerDebitosOfx(decodificarOfx(await arquivo.arrayBuffer())));
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  function confirmar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!operacao || !selecionados.length) return;
    if (atualizar(
      (draft) => importarDebitosOfx(draft, operacao, mes, dataAtualCaixa(), selecionados),
      `${selecionados.length === 1 ? "Débito registrado" : `${selecionados.length} débitos registrados`} no fluxo de caixa.`,
    )) fechar();
  }

  return (
    <Modal title="Importar extrato OFX" close={fechar}>
      <form onSubmit={confirmar}>
        <p>Exporte o OFX pelo aplicativo do banco. Confira os débitos do mês selecionado e escolha uma categoria para cada lançamento que deseja importar.</p>
        {operacoes.length > 1 && (
          <Field label="Operação que pagou os débitos">
            <select value={operacao} required onChange={(e) => setOperacao(e.target.value)}>
              <option value="">Selecione a operação</option>
              {operacoes.map((r) => <option key={r.id} value={r.id}>{r.nome}</option>)}
            </select>
          </Field>
        )}
        <Field label="Arquivo OFX">
          <input type="file" accept=".ofx,application/x-ofx,application/ofx" disabled={carregando}
            onChange={(e) => void ler(e.target.files?.[0])} />
        </Field>
        {carregando && <p role="status">Lendo extrato…</p>}
        {erro && <p role="alert" className="notice warning">{erro}</p>}
        {extrato && (
          <>
            {extrato.incompletos > 0 && <p className="notice warning">{extrato.incompletos} linhas sem dados suficientes ficaram fora da revisão.</p>}
            {extrato.debitos.length > debitos.length && <p className="muted">Débitos fora do mês selecionado ou com data futura ficaram fora da revisão.</p>}
            {debitos.length === 0 ? <p>Nenhum débito para revisar neste mês.</p> : (
              <div className="caixa-tabela">
                <table>
                  <thead><tr><th scope="col">Data e descrição</th><th scope="col">Valor</th><th scope="col">Categoria</th></tr></thead>
                  <tbody>
                    {debitos.map((debito) => {
                      const data = debito.data.split("-").reverse().join("/");
                      const candidatos = parecidos.get(`${debito.data}:${debito.valorCentavos}`);
                      const existente = existentes.get(debito.id);
                      return (
                        <tr key={debito.id}>
                          <td>{data} · {debito.descricao}</td>
                          <td>{dinheiro(debito.valorCentavos)}</td>
                          <td>{existente ? (
                            existente.data === debito.data && existente.valorCentavos === debito.valorCentavos
                              ? "Já lançado"
                              : "Já lançado com outra data ou valor. Confira no fluxo."
                          ) : (
                            <>
                              {candidatos?.length ? <p className="muted">Mesmo dia e valor já no caixa. Confira {candidatos[0]}{candidatos.length > 1 ? ` e mais ${candidatos.length - 1}` : ""} antes de importar.</p> : null}
                              <select aria-label={`Categoria de ${debito.descricao}, ${data}, ${dinheiro(debito.valorCentavos)}`}
                                value={categorias[debito.id] ?? ""}
                                onChange={(e) => setCategorias({ ...categorias, [debito.id]: e.target.value as CategoriaDebitoOfx | "" })}>
                                <option value="">Não importar</option>
                                {categoriasCaixa.saida.map((c) => <option key={c} value={c}>{c}</option>)}
                              </select>
                            </>
                          )}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
        <div className="form-actions">
          <button type="button" className="button" onClick={fechar}>Cancelar</button>
          <button type="submit" className="button primary" disabled={!operacao || !selecionados.length}>
            {selecionados.length ? `Confirmar ${selecionados.length} ${selecionados.length === 1 ? "débito" : "débitos"}` : "Confirmar débitos"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
