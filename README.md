# Demanda IA

Sistema para classificar e exibir **demandas técnicas de fibra óptica** vindas de grupos do WhatsApp.

| Pasta | Descrição |
|-------|-----------|
| `backend/` | API Express — webhook, classificação (IA ou local), persistência em PostgreSQL (`pg`) |
| `frontend/` | Painel [dashboard-demanda](https://github.com/TorresCleb/dashboard-demanda) (Next.js) |

## Pré-requisitos

- Node.js 18+ (recomendado 22+)
- npm
- PostgreSQL 15+ (ou Docker para subir via `docker compose up -d postgres`)

## Instalação

Na raiz do projeto:

```bash
npm run install:all
```

## Configuração

**Docker / Evolution API / PostgreSQL (raiz)** — copie e edite antes de rodar `docker compose up -d`:

```bash
copy .env.example .env
```

**Backend** — copie e edite se necessário:

```bash
copy backend\.env.example backend\.env
```

| Variável | Descrição |
|----------|-----------|
| `PORT` | Porta da API (padrão `3000`) |
| `DATABASE_URL` | String de conexão do PostgreSQL (ex: `postgresql://evolution:senha@localhost:5432/evolution`) |
| `TZ` | Fuso horário opcional para formatar data/hora (padrão `America/Sao_Paulo`) |
| `GEMINI_API_KEY` | Opcional ([Google AI Studio](https://aistudio.google.com/apikey)); vazio = palavras-chave locais |
| `GEMINI_MODEL` | Opcional; padrão `gemini-2.5-flash` |
| `EVOLUTION_API_KEY` | Chave de validação do webhook (`POST /webhook`). Se definida, exige o header `apikey`, `x-api-key` ou `Authorization: Bearer` |
| `GRUPOS_AUTORIZADOS` | IDs dos grupos do WhatsApp (`@g.us`) autorizados, separados por vírgula |
| `CORS_ORIGINS` | Origens permitidas no CORS (padrão `http://localhost:3000,http://localhost:3001`) |

**Frontend** — copie e edite se necessário:

```bash
copy frontend\.env.example frontend\.env.local
```

| Variável | Descrição |
|----------|-----------|
| `NEXT_PUBLIC_API_URL` | URL da API (padrão `http://localhost:3000`) |

## Executar (desenvolvimento)

Suba o PostgreSQL (e opcionalmente a Evolution API):

```bash
docker compose up -d
```

Na raiz, sobe **API + painel** ao mesmo tempo:

```bash
npm run dev
```

- **API:** http://localhost:3000  
- **Painel:** http://localhost:3001  

Ou separado:

```bash
npm run dev:backend
npm run dev:frontend
```

## Fluxo

1. Evolution API envia mensagens para `POST http://localhost:3000/webhook`
2. O backend valida a chave (se `EVOLUTION_API_KEY` estiver definida) e o grupo (`GRUPOS_AUTORIZADOS`)
3. O classificador (Gemini ou palavras-chave locais) estrutura a demanda e salva na tabela `demandas` no PostgreSQL
4. O painel consome `GET /resumo`, `GET /demandas`, `GET /demandas/:id`, `DELETE /demandas/:id`

## Estrutura

```
dashboard-demanda/
├── backend/
│   ├── server.js
│   ├── database.js
│   ├── classificador-gemini.js
│   ├── .env.example
│   └── package.json
├── frontend/
│   ├── app/
│   ├── components/
│   ├── lib/api.ts
│   ├── .env.example
│   └── package.json
├── docker-compose.yaml
├── .env.example
└── package.json
```
