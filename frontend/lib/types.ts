export interface Resumo {
  total: number
  rompimento: number
  cto: number
  caixaSemSinal: number
  ctoSinalAlto: number
  splitter: number
  urgentes: number
  concluidas: number
}

export type TipoDemanda =
  | 'ROMPIMENTO'
  | 'CTO'
  | 'Caixa sem sinal'
  | 'CTO Sinal alto'
  | 'Splitter'

export interface Demanda {
  id: number
  tecnico: string
  grupo?: string | null
  mensagem: string
  resumo: string
  tipo: TipoDemanda
  urgente: boolean
  concluida: boolean
  data: string
  hora: string
}
