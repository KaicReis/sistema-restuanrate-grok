import { fichaNoCanal, unidadeUso, unidadesFicha } from "./dna";
import type { Canal, Insumo, Produto, ReceitaCasa } from "./types";

export type PendenciaFicha = { caminho: string[]; mensagem: string };

const numeroPositivo = (valor: number) => Number.isFinite(valor) && valor > 0;
const perdaValida = (valor: number) => Number.isFinite(valor) && valor >= 0 && valor < 100;

export function pendenciasFicha(
  preparo: Produto | ReceitaCasa,
  insumos: Insumo[],
  receitas: ReceitaCasa[] = [],
  canal?: Canal,
): PendenciaFicha[] {
  const { restaurante_id } = preparo;
  const insumosDaOperacao = new Map(insumos
    .filter((insumo) => insumo.restaurante_id === restaurante_id)
    .map((insumo) => [insumo.id, insumo]));
  const receitasDaOperacao = new Map(receitas
    .filter((receita) => receita.restaurante_id === restaurante_id)
    .map((receita) => [receita.id, receita]));
  if ("perda" in preparo) receitasDaOperacao.set(preparo.id, preparo);

  const pendencias: PendenciaFicha[] = [];
  const receitasNoCaminho = new Set<string>();
  function adicionar(caminho: string[], mensagem: string) {
    pendencias.push({ caminho, mensagem });
  }

  function visitar(ficha: Produto | ReceitaCasa, caminho: string[]) {
    const receita = "perda" in ficha ? ficha : null;
    if (receita && receitasNoCaminho.has(receita.id)) {
      adicionar(caminho, "A receita faz referência a si mesma ao longo deste caminho.");
      return;
    }
    if (ficha.pendente) adicionar(caminho, receita ? "Revise e salve esta receita da casa." : "Revise e salve esta ficha técnica.");
    if (!numeroPositivo(ficha.rendimento)) adicionar(caminho, "Informe um rendimento maior que zero.");
    if (receita) {
      receitasNoCaminho.add(receita.id);
      if (!unidadesFicha(receita).includes(receita.unidade)) adicionar(caminho, "Escolha a unidade do rendimento.");
      if (!perdaValida(receita.perda)) adicionar(caminho, "Informe uma perda do preparo de 0% a menos de 100%.");
    }
    if (!ficha.itens.length) adicionar(caminho, "Adicione pelo menos um insumo ou uma receita.");

    for (const [indice, item] of ficha.itens.entries()) {
      const receitaVinculada = item.receita_id ? receitasDaOperacao.get(item.receita_id) : undefined;
      const insumo = insumosDaOperacao.get(item.insumo_id);
      const origem = receitaVinculada ?? insumo;
      const caminhoItem = [...caminho, origem?.nome || `Item ${indice + 1}`];
      if (!numeroPositivo(item.quantidade)) {
        adicionar(caminhoItem, "Informe uma quantidade maior que zero na ficha.");
      } else if (item.confirmar) {
        adicionar(caminhoItem, "Confirme a composição e a quantidade deste item.");
      }
      if (!perdaValida(item.perda)) adicionar(caminhoItem, "Informe uma perda adicional de 0% a menos de 100%.");
      if (!origem) {
        const vinculo = item.receita_id ? "Receita" : item.insumo_id ? "Insumo" : null;
        adicionar(caminhoItem, vinculo ? `${vinculo} não encontrado nesta operação.` : "Selecione um insumo ou uma receita.");
        continue;
      }

      const unidade = item.unidade ?? unidadeUso(origem);
      const unidades = unidadesFicha(origem);
      if (!unidades.includes(unidade)) {
        if (!unidade) adicionar(caminhoItem, "Escolha a unidade de uso na ficha.");
        else if (!receitaVinculada && unidade === "un") {
          adicionar(caminhoItem, "Informe em Insumos quantas fatias, peças ou unidades vêm na compra.");
        } else {
          const medida = receitaVinculada ? "o rendimento da receita" : "a unidade de compra do insumo";
          adicionar(caminhoItem, `A unidade ${unidade} não é compatível com ${medida}.`);
        }
      }

      if (receitaVinculada) visitar(receitaVinculada, caminhoItem);
      else if (insumo) {
        if (insumo.precoPendente) adicionar(caminhoItem, "Informe o preço de compra do insumo na competência.");
        else if (!Number.isFinite(insumo.preco) || insumo.preco < 0) adicionar(caminhoItem, "Informe um preço de compra válido.");
        if (!numeroPositivo(insumo.quantidade)) adicionar(caminhoItem, "Informe a quantidade comprada do insumo.");
        if (!unidades.includes(insumo.unidade)) adicionar(caminhoItem, "Escolha a unidade de compra do insumo.");
        if (!numeroPositivo(insumo.rendimento) || insumo.rendimento > 100) adicionar(caminhoItem, "Informe um rendimento do insumo maior que 0% e de até 100%.");
      }
    }
    if (receita) receitasNoCaminho.delete(receita.id);
  }

  const ficha = canal && !("perda" in preparo) ? fichaNoCanal(preparo, canal) : preparo;
  visitar(ficha, [preparo.nome || ("perda" in preparo ? "Receita da casa" : "Ficha técnica")]);
  return pendencias;
}
