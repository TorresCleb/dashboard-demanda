// ─────────────────────────────────────────────────────────────────────────────
// classificador-gemini.js
//
// Classificação via Google Gemini. Sem GEMINI_API_KEY, usa apenas palavras-chave.
// Fallback local também se a API falhar (rede, cota, chave inválida).
// ─────────────────────────────────────────────────────────────────────────────

const { GoogleGenerativeAI } = require('@google/generative-ai')

function getModel () {
  const chave = process.env.GEMINI_API_KEY?.trim()
  if (!chave) return null
  const nomeModelo = process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash'
  const genAI = new GoogleGenerativeAI(chave)
  return genAI.getGenerativeModel({ model: nomeModelo })
}

const TIPOS_VALIDOS = new Set([
  'ROMPIMENTO',
  'CTO',
  'Caixa sem sinal',
  'CTO Sinal alto',
  'Splitter',
])

const PROMPT_SISTEMA = `
Você é um classificador de demandas técnicas de redes de fibra óptica (FTTH).
Técnicos de campo enviam mensagens informais pelo WhatsApp (muitas vezes com abreviações e erros de digitação como "kto", "spl", "sinau") descrevendo solicitações de serviço.

Sua função é analisar a mensagem e retornar APENAS um JSON válido.

Categorias permitidas para o campo "tipo":
- "ROMPIMENTO"      → rompimento de cabo óptico, fibra partida, cabo caído ou poste abalroado.
- "CTO"             → abertura, instalação, troca ou limpeza de caixa terminal óptica (CTO/CDO).
- "Caixa sem sinal" → CTO/caixa totalmente sem sinal óptico ou apagada.
- "CTO Sinal alto"  → CTO/caixa com atenuação ou sinal alto (acima de -25dBm).
- "Splitter"        → inserção, troca ou manutenção de splitter (SPL), caixa cheia ou ampliação de portas (ex: ampliar 1x8 para 1x16 SPL).
- null              → mensagens que NÃO são solicitações técnicas de rede ou que devem ser ignoradas (ex: "bom dia", "ok", dúvidas administrativas, dados de cliente sem problema de rede, abertura de O.S preventiva / manutenção preventiva / vistoria preventiva, adequação de rede / readequação de rede, espinamento / espinar cabo).

Regras de exclusão (OBRIGATÓRIO):
- Mesmo que a mensagem cite "CTO", "KTO" ou "caixa", retorne SEMPRE {"tipo":null,"urgente":false,"resumo":""} se o pedido for sobre:
  - O.S preventiva (ou "preventiva")
  - Adequação ou readequação de rede
  - Espinamento (ou "espinar")

Regras para "urgente" (boolean):
- Marque como true se envolver: "ROMPIMENTO", "Caixa sem sinal", queda massiva ou palavras explícitas de urgência ("urgente", "sem acesso", "sem sinal").
- Nos demais casos, marque como false.

Regras para "resumo":
- Escreva uma frase técnica curta, clara e padronizada (sem espaços sobrando no início e sem caixa alta excessiva).
- Preserve códigos de caixa (ex: CTO B-576, CTO AV-452) e links exatos do Google Maps quando enviados na mensagem.
- NUNCA invente bairros, endereços ou códigos que não foram informados na mensagem original.
- Se "tipo" for null, retorne "".

Responda APENAS com JSON válido, sem blocos de código markdown (\`\`\`json) e sem texto adicional.
Formato:
{
  "tipo": "ROMPIMENTO" | "CTO" | "Caixa sem sinal" | "CTO Sinal alto" | "Splitter" | null,
  "urgente": true | false,
  "resumo": "string"
}

Exemplos:
Mensagem: "Necessário Abertura de KTO"
Resposta: {"tipo":"CTO","urgente":false,"resumo":"Abertura de CTO."}

Mensagem: "KtO SEM SINAU - CAIXA B 576"
Resposta: {"tipo":"Caixa sem sinal","urgente":true,"resumo":"CTO B-576 sem sinal óptico."}

Mensagem: "Necessário ampliação de Kto 1x8 - CTO: A 542"
Resposta: {"tipo":"Splitter","urgente":false,"resumo":"Necessário SPL 1x16 na CTO A-542."}

Mensagem: "sinal batendo -28 na cto AV 452 no endereço: https://maps.app.goo.gl/uU7ePNTuyykgs8Yr8"
Resposta: {"tipo":"CTO Sinal alto","urgente":false,"resumo":"CTO AV-452 com sinal atenuado (-28dBm) - Localização: https://maps.app.goo.gl/uU7ePNTuyykgs8Yr8"}

Mensagem: "abrir OS preventiva na CTO B 210"
Resposta: {"tipo":null,"urgente":false,"resumo":""}

Mensagem: "solicitar adequação de rede próximo à CTO A 115"
Resposta: {"tipo":null,"urgente":false,"resumo":""}

Mensagem: "precisa fazer espinamento no vão da CTO C 30"
Resposta: {"tipo":null,"urgente":false,"resumo":""}

Mensagem: "contato o cliente jose fernandes"
Resposta: {"tipo":null,"urgente":false,"resumo":""}

Mensagem: "bom dia"
Resposta: {"tipo":null,"urgente":false,"resumo":""}
`.trim()

function normalizarClassificacao (parsed) {
  const tipo = TIPOS_VALIDOS.has(parsed?.tipo) ? parsed.tipo : null
  if (!tipo) {
    return { tipo: null, urgente: false, resumo: '' }
  }

  const sempreUrgente = tipo === 'ROMPIMENTO' || tipo === 'Caixa sem sinal'
  return {
    tipo,
    urgente: sempreUrgente || Boolean(parsed?.urgente),
    resumo: typeof parsed?.resumo === 'string' ? parsed.resumo.trim() : ''
  }
}

async function classificarComGemini (mensagem) {
  const model = getModel()
  if (!model) {
    throw new Error('GEMINI_API_KEY não configurada')
  }

  const promptCompleto = `${PROMPT_SISTEMA}\n\nMensagem: "${mensagem}"`
  const resultado = await model.generateContent(promptCompleto)
  const textoResposta = resultado.response.text().trim()

  const textoLimpo = textoResposta
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()

  const parsed = JSON.parse(textoLimpo)
  return normalizarClassificacao(parsed)
}

const RE_IGNORAR = /preventiv[ao]|(?:re)?adequa[çc][aã]o(?:\s+de\s+rede)?|espinamento|espinar/i

function classificarLocal (mensagem) {
  const txt = mensagem.toLowerCase()
  const resumo = mensagem.trim()
  const temUrgencia = /urgente|sem acesso|sem sina[lu]|queda massiva/.test(txt)

  if (RE_IGNORAR.test(txt)) {
    return { tipo: null, urgente: false, resumo: '' }
  }

  if (/rompimento|cabo rompido|fibra rompida|fibra partida|cabo ca[ií]do|poste abalroado/.test(txt)) {
    return { tipo: 'ROMPIMENTO', urgente: true, resumo }
  }

  if (/sem sina[lu]|apagada/.test(txt)) {
    return { tipo: 'Caixa sem sinal', urgente: true, resumo }
  }

  const matchDbm = txt.match(/-\s*(2[5-9]|[3-9]\d)(?:[.,]\d+)?\s*(?:dbm)?/)
  if (/sinal alto|atenua[çc][aã]o|sinal atenuado/.test(txt) || (matchDbm && /sinal|sinau|cto|kto|cdo|caixa|batendo/.test(txt))) {
    return { tipo: 'CTO Sinal alto', urgente: temUrgencia, resumo }
  }

  if (/splitter|\bspl\b|divisor|1x4|1x8|1x16|amplia[çc][aã]o|caixa cheia|cto cheia|kto cheia/.test(txt)) {
    return { tipo: 'Splitter', urgente: temUrgencia, resumo }
  }

  if (/abertura de [ck]to|nova [ck]to|troca de [ck]to|limpeza de [ck]to|nova caixa|\b[ck]to\b|\bcdo\b/.test(txt)) {
    return { tipo: 'CTO', urgente: temUrgencia, resumo }
  }

  return { tipo: null, urgente: false, resumo: '' }
}

async function classificar (mensagem) {
  const temChave = Boolean(process.env.GEMINI_API_KEY?.trim())

  if (!temChave) {
    console.log('[classificador] Sem GEMINI_API_KEY — usando palavras-chave locais')
    return classificarLocal(mensagem)
  }

  try {
    const resultado = await classificarComGemini(mensagem)
    console.log(`[Gemini] tipo: ${resultado.tipo ?? 'ignorar'} | urgente: ${resultado.urgente}`)
    return resultado
  } catch (erro) {
    console.warn('[Gemini] Falhou, usando classificador local:', erro.message)
    return classificarLocal(mensagem)
  }
}

module.exports = { classificar }
