// ─────────────────────────────────────────────────────────────────────────────
// database.js — persistência em PostgreSQL (pg)
//
// Usa a variável de ambiente DATABASE_URL para conectar ao PostgreSQL.
// A tabela "demandas" é criada automaticamente ao iniciar o servidor via init().
// ─────────────────────────────────────────────────────────────────────────────

const { Pool } = require('pg')

const TIMEZONE = process.env.TZ || 'America/Sao_Paulo'

function criarPool () {
  const connectionString = process.env.DATABASE_URL?.trim()
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL não definida. Configure backend/.env com a string de conexão do PostgreSQL.'
    )
  }
  return new Pool({ connectionString })
}

let pool = null

function getPool () {
  if (!pool) {
    pool = criarPool()
  }
  return pool
}

function formatarDemanda (row) {
  const dataObj = new Date(row.criado_em)
  return {
    id: row.id,
    tecnico: row.tecnico,
    grupo: row.grupo ?? null,
    mensagem: row.mensagem,
    resumo: row.resumo,
    tipo: row.tipo,
    urgente: Boolean(row.urgente),
    concluida: Boolean(row.concluida),
    data: dataObj.toLocaleDateString('pt-BR', { timeZone: TIMEZONE }),
    hora: dataObj.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: TIMEZONE,
    }),
  }
}

// ── init() ────────────────────────────────────────────────────────────────────
//
// Valida a conexão e garante que a tabela, colunas e índices existem.

async function init () {
  const db = getPool()

  await db.query(`
    CREATE TABLE IF NOT EXISTS demandas (
      id         SERIAL PRIMARY KEY,
      tecnico    TEXT        NOT NULL,
      grupo      TEXT,
      mensagem   TEXT        NOT NULL,
      resumo     TEXT        NOT NULL,
      tipo       TEXT        NOT NULL,
      urgente    BOOLEAN     NOT NULL DEFAULT FALSE,
      concluida  BOOLEAN     NOT NULL DEFAULT FALSE,
      criado_em  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)

  // Migrações idempotentes para bancos criados antes das novas colunas
  await db.query(`
    ALTER TABLE demandas
    ADD COLUMN IF NOT EXISTS concluida BOOLEAN NOT NULL DEFAULT FALSE
  `)
  await db.query(`
    ALTER TABLE demandas
    ADD COLUMN IF NOT EXISTS grupo TEXT
  `)

  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_demandas_criado_em ON demandas (criado_em DESC)
  `)
  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_demandas_tipo ON demandas (tipo)
  `)
  await db.query(`
    CREATE INDEX IF NOT EXISTS idx_demandas_concluida ON demandas (concluida)
  `)

  const { rows } = await db.query('SELECT COUNT(*)::int AS total FROM demandas')
  console.log(`[DB] PostgreSQL conectado — ${rows[0].total} demanda(s) existente(s)`)
}

// ── inserir() ─────────────────────────────────────────────────────────────────

async function inserir ({ tecnico, grupo = null, mensagem, tipo, urgente, resumo, timestamp }) {
  const db = getPool()
  const criadoEm = timestamp ? new Date(timestamp) : new Date()

  const { rows } = await db.query(
    `
      INSERT INTO demandas (tecnico, grupo, mensagem, resumo, tipo, urgente, concluida, criado_em)
      VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7)
      RETURNING id, tecnico, grupo, mensagem, resumo, tipo, urgente, concluida, criado_em
    `,
    [tecnico, grupo, mensagem, resumo ?? mensagem, tipo, Boolean(urgente), criadoEm]
  )

  return formatarDemanda(rows[0])
}

// ── listar() ──────────────────────────────────────────────────────────────────

async function listar ({ tipo, busca, status } = {}) {
  const db = getPool()
  const condicoes = []
  const valores = []

  if (tipo) {
    valores.push(tipo)
    condicoes.push(`tipo = $${valores.length}`)
  }

  if (status === 'concluida') {
    condicoes.push('concluida = TRUE')
  } else if (status === 'pendente') {
    condicoes.push('concluida = FALSE')
  }

  if (busca) {
    valores.push(`%${busca}%`)
    const idx = valores.length
    condicoes.push(`(tecnico ILIKE $${idx} OR COALESCE(grupo, '') ILIKE $${idx} OR mensagem ILIKE $${idx} OR resumo ILIKE $${idx})`)
  }

  const where = condicoes.length > 0 ? `WHERE ${condicoes.join(' AND ')}` : ''
  const { rows } = await db.query(
    `
      SELECT id, tecnico, grupo, mensagem, resumo, tipo, urgente, concluida, criado_em
      FROM demandas
      ${where}
      ORDER BY criado_em DESC, id DESC
    `,
    valores
  )

  return rows.map(formatarDemanda)
}

// ── buscarPorId() ─────────────────────────────────────────────────────────────

async function buscarPorId (id) {
  if (!Number.isInteger(id) || id <= 0) return null

  const db = getPool()
  const { rows } = await db.query(
    `
      SELECT id, tecnico, grupo, mensagem, resumo, tipo, urgente, concluida, criado_em
      FROM demandas
      WHERE id = $1
    `,
    [id]
  )

  return rows[0] ? formatarDemanda(rows[0]) : null
}

// ── atualizarStatus() ─────────────────────────────────────────────────────────

async function atualizarStatus (id, concluida) {
  if (!Number.isInteger(id) || id <= 0) return null

  const db = getPool()
  const { rows } = await db.query(
    `
      UPDATE demandas
      SET concluida = $2
      WHERE id = $1
      RETURNING id, tecnico, grupo, mensagem, resumo, tipo, urgente, concluida, criado_em
    `,
    [id, Boolean(concluida)]
  )

  return rows[0] ? formatarDemanda(rows[0]) : null
}

// ── remover() ─────────────────────────────────────────────────────────────────

async function remover (id) {
  if (!Number.isInteger(id) || id <= 0) return null

  const db = getPool()
  const { rows } = await db.query(
    `
      DELETE FROM demandas
      WHERE id = $1
      RETURNING id, tecnico, grupo, mensagem, resumo, tipo, urgente, concluida, criado_em
    `,
    [id]
  )

  return rows[0] ? formatarDemanda(rows[0]) : null
}

// ── resumo() ──────────────────────────────────────────────────────────────────

async function resumo () {
  const db = getPool()
  const { rows } = await db.query(`
    SELECT
      COUNT(*)::int                                             AS total,
      COUNT(*) FILTER (WHERE tipo = 'ROMPIMENTO')::int          AS rompimento,
      COUNT(*) FILTER (WHERE tipo = 'CTO')::int                 AS cto,
      COUNT(*) FILTER (WHERE tipo = 'Caixa sem sinal')::int     AS "caixaSemSinal",
      COUNT(*) FILTER (WHERE tipo = 'CTO Sinal alto')::int      AS "ctoSinalAlto",
      COUNT(*) FILTER (WHERE tipo = 'Splitter')::int            AS splitter,
      COUNT(*) FILTER (WHERE urgente = TRUE)::int               AS urgentes,
      COUNT(*) FILTER (WHERE concluida = TRUE)::int             AS concluidas
    FROM demandas
  `)

  return rows[0]
}

// ── close() ───────────────────────────────────────────────────────────────────

async function close () {
  if (pool) {
    await pool.end()
    pool = null
  }
}

module.exports = { init, inserir, listar, buscarPorId, atualizarStatus, remover, resumo, close }