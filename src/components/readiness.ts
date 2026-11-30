import type { Canal, Database, Produto, ReceitaCasa } from "@/lib/types";
import { calcularCMV, custoReceita, fichaNoCanal } from "@/lib/dna";
import { insumosMes } from "@/lib/v2";
export function preparoPendente(
  db: Database,
  mes: string,
  p: Produto | ReceitaCasa,
  casa = false,
  canal?: Canal,
) {
  if (p.pendente || !p.itens.length) return true;
  try {
    if (casa)
      custoReceita(p as ReceitaCasa, insumosMes(db, mes), db.receitas ?? []);
    else {
      const produto = p as Produto;
      calcularCMV(canal ? fichaNoCanal(produto, canal) : produto, insumosMes(db, mes), db.receitas);
    }
    return false;
  } catch {
    return true;
  }
}
