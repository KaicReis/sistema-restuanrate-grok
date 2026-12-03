"use client";

import { useMemo, useState, type FormEvent } from "react";
import { dinheiro } from "@/lib/dna";
import {
  decodificarOfx,
  importarDebitosOfx,
  lerDebitosOfx,
  LIMITE_ARQUIVO_OFX,
  movimentosPorIdOfx,
  sugerirComprasOfx,
  type SelecaoDebitoOfx,
} from "@/lib/extrato-ofx";
import { categoriasCaixa, dataAtualCaixa } from "@/lib/fluxo-caixa";
import { chaveFiscal } from "@/lib/purchases";
import type { Restaurante } from "@/lib/types";
import { ConferirRepassesInfinitePay } from "./conferir-repasses-infinitepay";
import { useSistema } from "./context";
import { Field, Modal } from "./ui";

const dataBR = (data: string) => data.split("-").reverse().join("/");

export function ImportarExtratoOfx({ operacoes, fechar }: { operacoes: Restaurante[]; fechar: () => void }) {
  const { db, mes, atualizar } = useSistema();
  const [operacao, setOperacao] = useState(operacoes.length === 1 ? operacoes[0].id : "");
  const [extrato, setExtrato] = useState<Awaited<ReturnType<typeof lerDebitosOfx>> | null>(null);
  const [escolhas, setEscolhas] = useState<Record<string, string>>({});
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  const hoje = dataAtualCaixa();
  const debitos = useMemo(() =>
    extrato?.debitos.filter((d) => d.data.startsWith(`${mes}-`) && d.data <= hoje) ?? [],
  [extrato, hoje, mes]);
  const creditosInfinitePay = useMemo(() =>
    extrato?.creditosInfinitePay?.filter((d) => d.data.startsWith(`${mes}-`) && d.data <= hoje) ?? [],
  [extrato, hoje, mes]);
  const existentes = useMemo(() => movimentosPorIdOfx(db.movimentosCaixa ?? []), [db.movimentosCaixa]);
  const { sugestoes, ambiguos } = useMemo(() => sugerirComprasOfx(db, operacao, debitos), [db, operacao, debitos]);
  const parecidos = useMemo(() => {
    const mapa = new Map<string, string[]>();
    for (const movimento of db.movimentosCaixa ?? []) {
      if (movimento.tipo !== "saida" || !movimento.data.startsWith(`${mes}-`)) continue;
      const chave = `${movimento.data}:${movimento.valorCentavos}`;
      const nomes = mapa.get(chave) ?? [];
      nomes.push(movimento.descricao);
      mapa.set(chave, nomes);
    }
    return mapa;
  }, [db.movimentosCaixa, mes]);
  const selecionados = debitos.flatMap((debito): SelecaoDebitoOfx[] => {
    const escolha = escolhas[debito.id];
    if (!escolha || existentes.has(debito.id)) return [];
    const compra = sugestoes.get(debito.id)?.compra;
    if (compra && escolha === `compra:${compra.id}`) return [{ ...debito, compraId: compra.id }];
    const categoria = categoriasCaixa.saida.find((c) => c === escolha);
    return categoria ? [{ ...debito, categoria }] : [];
  });

  async function ler(arquivo?: File) {
    setExtrato(null);
    setEscolhas({});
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
      (draft) => importarDebitosOfx(draft, operacao, mes, dataAtualCaixa(), selecionados, debitos),
      `${selecionados.length === 1 ? "Débito registrado" : `${selecionados.length} débitos registrados`} no fluxo de caixa.`,
    )) fechar();
  }

  return (
    <Modal title="Importar extrato OFX" close={fechar}>
      <form onSubmit={confirmar}>
        <p>Confira os débitos do mês selecionado. Vincule à compra quando for o mesmo pagamento ou escolha uma categoria para registrar uma saída separada.</p>
        {operacoes.length > 1 && (
          <Field label="Operação que pagou os débitos">
            <select value={operacao} required onChange={(e) => {
              setOperacao(e.target.value);
              setEscolhas({});
            }}>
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
            <ConferirRepassesInfinitePay creditos={creditosInfinitePay} mes={mes} />
            {debitos.length === 0 ? <p>Nenhum débito para revisar neste mês.</p> : (
              <div className="caixa-tabela">
                <table>
                  <thead><tr><th scope="col">Data e descrição</th><th scope="col">Valor</th><th scope="col">Compra ou categoria</th></tr></thead>
                  <tbody>
                    {debitos.map((debito) => {
                      const data = dataBR(debito.data);
                      const candidatos = parecidos.get(`${debito.data}:${debito.valorCentavos}`);
                      const existente = existentes.get(debito.id);
                      const sugestao = sugestoes.get(debito.id);
                      const compra = sugestao?.compra;
                      const numero = compra && (compra.originais?.numeroDocumento || chaveFiscal(compra)?.slice(25, 34));
                      const vinculo = compra ? `compra:${compra.id}` : undefined;
                      const escolha = escolhas[debito.id] ?? "";
                      const perdeuVinculo = escolha.startsWith("compra:") && escolha !== vinculo;
                      return (
                        <tr key={debito.id}>
                          <td>{data} · {debito.descricao}</td>
                          <td>{dinheiro(debito.valorCentavos)}</td>
                          <td>{existente ? (
                            existente.data === debito.data && existente.valorCentavos === debito.valorCentavos
                              ? existente.compra_id ? "Já vinculado à compra" : "Já lançado"
                              : "Já lançado com outra data ou valor. Confira no fluxo."
                          ) : (
                            <>
                              {compra && (
                                <p>
                                  Compra sugerida · <strong>{compra.fornecedor}</strong>{numero && ` · nº ${numero}`} · {dataBR(compra.data)}.
                                  {" "}{sugestao.pago ? "A data e o valor do pagamento já registrado coincidem. O vínculo usa esse lançamento."
                                    : sugestao.motivo === "fornecedor" ? "O fornecedor e o valor coincidem. Confira o documento antes de vincular."
                                    : "A data e o valor da compra coincidem. Confira o recebedor antes de vincular."}
                                </p>
                              )}
                              {ambiguos.has(debito.id) && <p className="muted">Há mais de uma correspondência possível entre compras, débitos e pagamentos. Confira antes de lançar.</p>}
                              {perdeuVinculo && <p className="muted">A sugestão mudou. Confira a compra e selecione novamente.</p>}
                              {!sugestao?.pago && candidatos?.length ? <p className="muted">Mesmo dia e valor já no caixa. Confira {candidatos[0]}{candidatos.length > 1 ? ` e mais ${candidatos.length - 1}` : ""} antes de importar.</p> : null}
                              <select aria-label={`Compra ou categoria de ${debito.descricao}, ${data}, ${dinheiro(debito.valorCentavos)}`}
                                value={perdeuVinculo ? "" : escolha}
                                onChange={(e) => setEscolhas({ ...escolhas, [debito.id]: e.target.value })}>
                                <option value="">Não importar</option>
                                {vinculo && <option value={vinculo}>Vincular à compra</option>}
                                <optgroup label="Lançar separadamente">
                                  {categoriasCaixa.saida.map((c) => <option key={c} value={c}>{c}</option>)}
                                </optgroup>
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
