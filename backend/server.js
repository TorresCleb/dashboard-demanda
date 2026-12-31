// ─────────────────────────────────────────────────────────────────────────────
// server.js
//
// Ponto de entrada da API. Aqui definimos todas as rotas HTTP.
// Pense neste arquivo como o "porteiro" do sistema:
// ele recebe as requisições, chama quem sabe fazer o trabalho
// (classificador, banco de dados) e devolve a resposta.
// ─────────────────────────────────────────────────────────────────────────────

// dotenv primeiro: classificador e outras libs leem process.env ao carregar
require('dotenv').config()

const express = require('express')
const cors = require('cors')

const db = require('./database')
const { classificar } = require('./classificador-gemini')


const GRUPOS_AUTORIZADOS = new Set(
  (process.env.GRUPOS_AUTORIZADOS ?? '')
    .split(',')
    .map(g => g.trim())
    .filter(Boolean)
)

const GRUPOS_NOMES = new Map(
  (process.env.GRUPOS_NOMES ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .map(item => {
      const idx = item.indexOf(':')
      if (idx === -1) return null
      const id = item.slice(0, idx).trim()
      const nome = item.slice(idx + 1).trim()
      return id && nome ? [id, nome] : null
    })
    .filter(Boolean)
)

const normalizarOrigem = (url) => url.trim().replace(/\/+$/, '')

const CORS_ORIGINS = new Set(
  (process.env.CORS_ORIGINS || 'http://localhost:3000,http://localhost:3001')
    .split(',')
    .map(normalizarOrigem)
    .filter(Boolean)
)

const EVOLUTION_API_KEY = process.env.EVOLUTION_API_KEY?.trim() || ''

const app = express()
const PORT = process.env.PORT || 3000

// ── Middlewares ───────────────────────────────────────────────────────────────
//
// Middlewares são funções que processam a requisição ANTES de chegar na rota.
//
// cors()         → permite que o painel React (rodando em outra porta/domínio)
//                  acesse esta API. Sem isso, o navegador bloqueia a requisição.
//
// express.json() → faz o Express conseguir ler o corpo das requisições em JSON.
//                  Sem isso, req.body seria undefined.

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true)
    if (CORS_ORIGINS.has(normalizarOrigem(origin))) {
      return callback(null, true)
    }
    return callback(null, false)
  }
}))
app.use(express.json())


// ─────────────────────────────────────────────────────────────────────────────
// ROTA 1: POST /webhook
//
// Esta é a rota mais importante. O Evolution API chama ela automaticamente
// toda vez que uma mensagem nova chega no grupo do WhatsApp.
//
// O fluxo completo acontece aqui:
//   1. Valida a chave do webhook (se EVOLUTION_API_KEY estiver definida)
//   2. Recebe o payload do Evolution API
//   3. Filtra: só processa mensagens de grupos autorizados
//   4. Extrai o nome do técnico e o texto
//   5. Chama a IA para classificar
//   6. Salva no banco
// ─────────────────────────────────────────────────────────────────────────────

app.post('/webhook', async (req, res) => {
  try {
    // Validação opcional da chave enviada pelo Evolution API
    if (EVOLUTION_API_KEY) {
      const authHeader = req.get('authorization') || ''
      const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
      const chaveRecebida = (
        req.get('apikey') ||
        req.get('x-api-key') ||
        bearerToken ||
        req.body?.apikey ||
        ''
      ).trim()

      if (chaveRecebida !== EVOLUTION_API_KEY) {
        console.warn('[Webhook] Requisição rejeitada: API key inválida ou ausente')
        return res.status(401).json({ ok: false, erro: 'Não autorizado' })
      }
    }

    // req.body é o objeto JSON que o Evolution API enviou
    const payload = req.body

    // Ignora qualquer evento que não seja "mensagem nova"
    // O Evolution API dispara vários tipos de evento (conexão, status, etc.)
    // Queremos apenas mensagens de texto chegando
    if (payload.event !== 'messages.upsert') return res.sendStatus(200)

    const data = payload.data
    const remoteJid = data?.key?.remoteJid ?? ''

    // remoteJid identifica de onde veio a mensagem.
    // Grupos sempre terminam com "@g.us".
    // Conversas diretas terminam com "@s.whatsapp.net".
    // Só queremos processar mensagens de grupos.



    if (!remoteJid.endsWith('@g.us')) return res.sendStatus(200)

    if (!GRUPOS_AUTORIZADOS.has(remoteJid)) {
      console.log(`[Webhook] Grupo não autorizado ignorado: ${remoteJid}`)
      return res.sendStatus(200)
    }

    // Ignora mensagens que o próprio número conectado enviou
    // (para não criar demandas a partir das respostas automáticas do bot)
    if (data?.key?.fromMe) return res.sendStatus(200)

    // Extrai o texto de mensagens comuns e legendas de mídia (imagem, vídeo, documento)
    const extrairTextoMensagem = (msg) => {
      if (!msg) return ''
      const conteudo = msg.ephemeralMessage?.message
        ?? msg.viewOnceMessage?.message
        ?? msg.viewOnceMessageV2?.message
        ?? msg.viewOnceMessageV2Extension?.message
        ?? msg

      return conteudo.conversation
        ?? conteudo.extendedTextMessage?.text
        ?? conteudo.imageMessage?.caption
        ?? conteudo.videoMessage?.caption
        ?? conteudo.documentMessage?.caption
        ?? conteudo.documentWithCaptionMessage?.message?.documentMessage?.caption
        ?? ''
    }

    const tecnico = data.pushName ?? 'Desconhecido'
    const mensagem = extrairTextoMensagem(data.message)

    // Não processa mensagens sem texto/legenda (áudios, stickers, fotos sem legenda...)
    if (!mensagem.trim()) return res.sendStatus(200)



    // ── Aqui entra a IA ───────────────────────────────────────────────────────
    //
    // classificar() é uma função assíncrona (async), por isso usamos "await".
    // "await" significa: "espere essa operação terminar antes de continuar".
    //
    // Enquanto o classificador (Gemini ou local) processa (~0,5–2 s), o Node.js pode atender
    // outras requisições — ele não fica travado esperando.
    //
    // A função devolve: { tipo, urgente, resumo }

    const { tipo, urgente, resumo } = await classificar(mensagem)

    // Se a IA retornou tipo null, é uma mensagem irrelevante (ex: "bom dia")
    // Não criamos demanda, apenas confirmamos o recebimento com status 200
    if (!tipo) return res.sendStatus(200)

    // Converte o timestamp Unix (segundos desde 1970) em data legível
    // O WhatsApp envia o horário neste formato numérico
    const timestamp = data.messageTimestamp
      ? new Date(data.messageTimestamp * 1000).toISOString()
      : new Date().toISOString()

    // Resolve o nome amigável do grupo (ou usa o próprio remoteJid como fallback)
    const grupo = GRUPOS_NOMES.get(remoteJid) || remoteJid

    // Salva a demanda completa no banco de dados
    // O campo "resumo" vem da IA — é uma frase mais clara que o texto original
    const demanda = await db.inserir({ tecnico, grupo, mensagem, tipo, urgente, resumo, timestamp })

    console.log(`[Nova demanda] ${tipo} · ${grupo} · ${tecnico} · resumo: ${resumo}`)

    // Responde com status 201 (Created) e os dados da demanda criada
    res.status(201).json({ ok: true, demanda })

  } catch (erro) {
    // Se algo deu errado (IA fora do ar, erro no banco, etc.),
    // loga o erro e responde com 500 (Internal Server Error)
    console.error('[Webhook error]', erro)
    res.status(500).json({ ok: false, erro: erro.message })
  }
})


// ─────────────────────────────────────────────────────────────────────────────
// ROTA 2: GET /demandas
//
// O painel React chama esta rota para buscar a lista de demandas.
// Aceita filtros opcionais via query string:
//   GET /demandas              → todas
//   GET /demandas?tipo=CTO     → só CTOs
//   GET /demandas?busca=carlos → filtra por nome ou texto
// ─────────────────────────────────────────────────────────────────────────────

app.get('/demandas', async (req, res) => {
  try {
    // req.query contém os parâmetros depois do "?" na URL
    const { tipo, busca, status } = req.query
    const lista = await db.listar({ tipo, busca, status })
    res.json(lista)
  } catch (erro) {
    console.error('[GET /demandas error]', erro)
    res.status(500).json({ erro: 'Erro ao listar demandas' })
  }
})


// ─────────────────────────────────────────────────────────────────────────────
// ROTA 3: GET /demandas/:id
//
// Busca uma demanda específica pelo ID.
// O ":id" é um parâmetro dinâmico — funciona para qualquer número.
// Ex: GET /demandas/42 → busca a demanda de ID 42
// ─────────────────────────────────────────────────────────────────────────────

app.get('/demandas/:id', async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ erro: 'ID inválido' })
  }

  try {
    const demanda = await db.buscarPorId(id)
    if (!demanda) return res.status(404).json({ erro: 'Demanda não encontrada' })
    res.json(demanda)
  } catch (erro) {
    console.error('[GET /demandas/:id error]', erro)
    res.status(500).json({ erro: 'Erro ao buscar demanda' })
  }
})


// ─────────────────────────────────────────────────────────────────────────────
// ROTA 3.1: PATCH /demandas/:id
//
// Marca ou desmarca uma demanda como concluída.
// Espera corpo JSON: { "concluida": true | false }
// ─────────────────────────────────────────────────────────────────────────────

app.patch('/demandas/:id', async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ erro: 'ID inválido' })
  }

  if (typeof req.body?.concluida !== 'boolean') {
    return res.status(400).json({ erro: 'Campo "concluida" deve ser boolean' })
  }

  try {
    const atualizada = await db.atualizarStatus(id, req.body.concluida)
    if (!atualizada) return res.status(404).json({ erro: 'Demanda não encontrada' })
    res.json(atualizada)
  } catch (erro) {
    console.error('[PATCH /demandas/:id error]', erro)
    res.status(500).json({ erro: 'Erro ao atualizar status da demanda' })
  }
})


// ─────────────────────────────────────────────────────────────────────────────
// ROTA 4: DELETE /demandas/:id
//
// Remove uma demanda pelo ID.
// Chamada quando o usuário clica no ícone de lixeira no painel.
// ─────────────────────────────────────────────────────────────────────────────

app.delete('/demandas/:id', async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ erro: 'ID inválido' })
  }

  try {
    const removida = await db.remover(id)
    if (!removida) return res.status(404).json({ erro: 'Demanda não encontrada' })
    res.json({ ok: true })
  } catch (erro) {
    console.error('[DELETE /demandas/:id error]', erro)
    res.status(500).json({ erro: 'Erro ao remover demanda' })
  }
})


// ─────────────────────────────────────────────────────────────────────────────
// ROTA 5: GET /resumo
//
// Retorna os contadores para os cards de métricas no topo do painel.
// Ex: { total: 12, rompimento: 2, cto: 4, caixaSemSinal: 1, ctoSinalAlto: 2, splitter: 3, urgentes: 3 }
// ─────────────────────────────────────────────────────────────────────────────

app.get('/resumo', async (req, res) => {
  try {
    const dados = await db.resumo()
    res.json(dados)
  } catch (erro) {
    console.error('[GET /resumo error]', erro)
    res.status(500).json({ erro: 'Erro ao carregar resumo' })
  }
})


// ── Inicia o servidor ─────────────────────────────────────────────────────────
//
// Inicializa a conexão e tabela no PostgreSQL antes de começar a escutar.

async function iniciar () {
  try {
    await db.init()
  } catch (erro) {
    console.error('[DB] Falha ao inicializar PostgreSQL:', erro.message)
    process.exit(1)
  }

  const server = app.listen(PORT, () => {
    console.log(`API rodando em http://localhost:${PORT}`)
    console.log(`Webhook esperando em http://localhost:${PORT}/webhook`)
  })

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\nPorta ${PORT} já está em uso por outro processo.`)
      console.error('Libere a porta ou use outra: crie backend/.env com PORT=<numero livre>.')
      console.error(`No PowerShell: netstat -ano | findstr :${PORT}`)
      console.error('Anote o PID na última coluna e execute: taskkill /PID <PID> /F\n')
    } else {
      console.error(err)
    }
    process.exit(1)
  })

  const encerrar = async () => {
    server.close(async () => {
      await db.close()
      process.exit(0)
    })
  }

  process.on('SIGINT', encerrar)
  process.on('SIGTERM', encerrar)
}

iniciar()
