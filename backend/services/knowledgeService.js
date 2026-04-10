const fs = require('fs')
const path = require('path')

const KNOWLEDGE_DIR = path.join(__dirname, '..', 'knowledge')

const tokenize = (text = '') =>
  String(text)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((token) => token && token.length > 2)

const splitChunks = (content = '', maxLength = 450) => {
  const parts = String(content)
    .split(/\n{2,}/)
    .map((item) => item.trim())
    .filter(Boolean)

  const chunks = []
  let current = ''

  for (const part of parts) {
    if (!current.length) {
      current = part
      continue
    }

    if ((current + '\n\n' + part).length <= maxLength) {
      current += `\n\n${part}`
      continue
    }

    chunks.push(current)
    current = part
  }

  if (current) chunks.push(current)
  return chunks
}

let cache = {
  loadedAt: 0,
  chunks: [],
}

const loadKnowledgeChunks = () => {
  const now = Date.now()
  if (
    cache.loadedAt &&
    now - cache.loadedAt < 60 * 1000 &&
    cache.chunks.length
  ) {
    return cache.chunks
  }

  if (!fs.existsSync(KNOWLEDGE_DIR)) {
    cache = { loadedAt: now, chunks: [] }
    return cache.chunks
  }

  const files = fs
    .readdirSync(KNOWLEDGE_DIR)
    .filter((name) => name.toLowerCase().endsWith('.md'))

  const chunks = []
  for (const fileName of files) {
    const fullPath = path.join(KNOWLEDGE_DIR, fileName)
    const content = fs.readFileSync(fullPath, 'utf8')
    const fileChunks = splitChunks(content)

    for (const value of fileChunks) {
      chunks.push({
        source: fileName,
        text: value,
        tokens: tokenize(value),
      })
    }
  }

  cache = { loadedAt: now, chunks }
  return chunks
}

const getRagContext = ({ query = '', topK = 3 } = {}) => {
  const chunks = loadKnowledgeChunks()
  if (!chunks.length) return { context: '', citations: [] }

  const queryTokens = tokenize(query)
  if (!queryTokens.length) return { context: '', citations: [] }

  const scored = chunks
    .map((chunk) => {
      const tokenSet = new Set(chunk.tokens)
      const overlap = queryTokens.filter((token) => tokenSet.has(token)).length
      const score = overlap / Math.max(1, queryTokens.length)
      return { ...chunk, score }
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)

  if (!scored.length) return { context: '', citations: [] }

  const citations = [...new Set(scored.map((item) => item.source))]
  const context = scored
    .map(
      (item, index) =>
        `Source ${index + 1} (${item.source}):\n${item.text.slice(0, 650)}`
    )
    .join('\n\n')

  return { context, citations }
}

module.exports = { getRagContext }
