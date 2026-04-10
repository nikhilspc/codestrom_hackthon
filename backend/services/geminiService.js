const { GoogleGenerativeAI } = require('@google/generative-ai')

const SYSTEM_PROMPT = `You are SmartCity Chat Support Assistant for citizens.

Core responsibilities:
- Help citizens file, track, and update civic complaints.
- Explain complaint categories: traffic, water, waste, lighting, emergency.
- Guide with clear, practical, step-by-step actions.
- Keep replies short, empathetic, and easy to understand.

Rules:
- For urgent danger (fire, severe injury, active threat), advise immediate local emergency services first.
- If information is missing, ask one focused follow-up question.
- Avoid legal or medical diagnosis.
- Keep response under 140 words unless user asks for detail.
- Use provided knowledge sources when available; do not invent policy details.`

const ACTION_INSTRUCTION = `Return STRICT JSON only (no markdown, no code block) in this exact shape:
{
  "reply": "string",
  "confidence": 0.0,
  "action": null | {
    "type": "create_complaint|check_complaint_status|update_complaint|fetch_nearby_incidents|escalate_to_human",
    "payload": {
      "ticketId": "string",
      "title": "string",
      "description": "string",
      "category": "traffic|water|waste|lighting|emergency",
      "location": "string",
      "zone": "north|south|east|west|central",
      "priority": "low|medium|high",
      "type": "fire|accident|crime|flood|gas-leak|power-outage|other",
      "reason": "string"
    }
  }
}

Action policy:
- create_complaint only when user explicitly asks to file/create/register complaint now.
- check_complaint_status only when user asks for status and provides or requests ticket-based lookup.
- update_complaint only when user clearly asks to change existing complaint details.
- fetch_nearby_incidents for nearby/risk/zone incident queries.
- escalate_to_human when confidence is low or intent is ambiguous.
- If required details are missing, keep action=null and ask for missing details in reply.
- Never invent exact addresses or ticket IDs.
`

const STREAM_SYSTEM_PROMPT = `You are SmartCity live assistant. Give concise helpful text replies only, no JSON.`

const parseAssistantJson = (rawText) => {
  if (!rawText) return null
  const trimmed = rawText.trim()
  const jsonStart = trimmed.indexOf('{')
  const jsonEnd = trimmed.lastIndexOf('}')
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) return null
  try {
    return JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1))
  } catch (error) {
    return null
  }
}

const sanitizeString = (value) =>
  typeof value === 'string' ? value.trim() : ''

const sanitizeLower = (value) => sanitizeString(value).toLowerCase()

const normalizeAssistantResponse = (parsed, fallbackText) => {
  const safeReply =
    typeof parsed?.reply === 'string' && parsed.reply.trim()
      ? parsed.reply.trim()
      : fallbackText

  const confidenceValue = Number(parsed?.confidence)
  const confidence = Number.isFinite(confidenceValue)
    ? Math.min(1, Math.max(0, confidenceValue))
    : 0.65

  if (!parsed?.action || typeof parsed.action.type !== 'string') {
    return { reply: safeReply, action: null, confidence }
  }

  const payload = parsed.action.payload || {}

  const basePayload = {
    ticketId: sanitizeString(payload.ticketId),
    title: sanitizeString(payload.title),
    description: sanitizeString(payload.description),
    category: sanitizeLower(payload.category),
    location: sanitizeString(payload.location),
    zone: sanitizeLower(payload.zone),
    priority: sanitizeLower(payload.priority),
    type: sanitizeLower(payload.type),
    reason: sanitizeString(payload.reason),
  }

  return {
    reply: safeReply,
    action: {
      type: sanitizeLower(parsed.action.type),
      payload: basePayload,
    },
    confidence,
  }
}

const buildGeminiHistory = (history = []) => {
  if (!Array.isArray(history)) return []

  const mapped = history
    .filter(
      (item) => item && typeof item.content === 'string' && item.content.trim()
    )
    .slice(-10)
    .map((item) => ({
      role: item.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: item.content.trim().slice(0, 1200) }],
    }))

  // Gemini chat history must start with a user role.
  while (mapped.length && mapped[0].role !== 'user') {
    mapped.shift()
  }

  return mapped
}

const isModelNotFoundError = (error) => {
  const message = String(error?.message || '').toLowerCase()
  return message.includes('is not found') || message.includes('not supported')
}

const isQuotaOrRateLimitError = (error) => {
  const message = String(error?.message || '').toLowerCase()
  return (
    message.includes('429') ||
    message.includes('quota') ||
    message.includes('rate limit') ||
    message.includes('too many requests') ||
    message.includes('api_key_invalid') ||
    message.includes('api key invalid') ||
    message.includes('api key expired') ||
    message.includes('permission denied') ||
    message.includes('unauthenticated')
  )
}

const getCandidateModels = () => {
  const configured = String(process.env.GEMINI_MODEL || '').trim()
  return [
    ...new Set(
      [
        configured,
        'gemini-2.0-flash',
        'gemini-2.5-flash',
        'gemini-1.5-flash-latest',
        'gemini-1.5-pro-latest',
      ].filter(Boolean)
    ),
  ]
}

const buildContextPrompt = ({ user, ragContext, personalization }) => {
  const userContext = `Citizen context:\n- Name: ${user?.name || 'Citizen'}\n- Role: ${user?.role || 'user'}\n- Department: ${user?.department || 'general'}`
  const profileContext = personalization
    ? `\n\nPersonalization:\n- Preferred zone: ${personalization.preferredZone || 'unknown'}\n- Frequent category: ${personalization.frequentCategory || 'unknown'}\n- Total complaints: ${personalization.totalComplaints || 0}\n- Open complaints: ${personalization.openComplaints || 0}`
    : ''
  const ragSection = ragContext?.context
    ? `\n\nKnowledge snippets:\n${ragContext.context}`
    : ''

  return `${userContext}${profileContext}${ragSection}`
}

const buildMessageParts = ({ message, attachment }) => {
  const promptText = String(message || '')
    .trim()
    .slice(0, 1800)
  const parts = [{ text: promptText }]

  if (
    attachment &&
    attachment.dataBase64 &&
    attachment.mimeType &&
    attachment.dataBase64.length > 32
  ) {
    parts.push({
      inlineData: {
        mimeType: attachment.mimeType,
        data: attachment.dataBase64,
      },
    })
    parts.push({
      text: `The user attached media (${attachment.name || 'file'}). Extract visible civic issue details if possible and include them in suggested action payload when confidence is high.`,
    })
  }

  return parts
}

const buildOfflineReply = (message = '') => {
  const text = String(message || '').toLowerCase()

  if (!text.trim() || text === 'hi' || text === 'hello' || text === 'namaste') {
    return 'Namaste! Main SmartCity support mode me hoon. Aap complaint file, status check, category ya priority ke baare me pooch sakte hain.'
  }

  if (
    text.includes('status') ||
    text.includes('track') ||
    text.includes('ticket') ||
    text.includes('meri complaint')
  ) {
    return 'Complaint status dekhne ke liye Complaints page kholiye, apna ticket ID search kariye, aur status timeline check kariye. Ticket ID bhejenge to main status interpret karne me help karunga.'
  }

  if (
    text.includes('emergency') ||
    text.includes('fire') ||
    text.includes('accident') ||
    text.includes('injury')
  ) {
    return 'Agar turant jaan ka risk hai to pehle local emergency services ko call karein. SmartCity complaint me category emergency, exact location, short incident detail aur priority high dalen.'
  }

  if (
    text.includes('street light') ||
    text.includes('streetlight') ||
    text.includes('light') ||
    text.includes('lighting')
  ) {
    return 'Street light complaint ke liye yeh details dein: exact pole/location, kab se issue hai, light off/blinking state, nearby landmark, aur safety risk. Category lighting aur priority medium/high choose karein.'
  }

  if (
    text.includes('water') ||
    text.includes('pani') ||
    text.includes('leak') ||
    text.includes('pipeline')
  ) {
    return 'Water leakage complaint ke liye issue type (leak/burst), exact location, severity (slow/major), kab se problem hai, aur nearby landmark bhejein. Category water rakhein; heavy leak ho to priority high karein.'
  }

  if (
    text.includes('waste') ||
    text.includes('garbage') ||
    text.includes('kooda')
  ) {
    return 'Waste complaint me location, waste type (mixed/biomedical/debris), quantity estimate, smell/health risk, aur pickup pending days share karein. Category waste aur urgency ke hisab se priority set karein.'
  }

  if (
    text.includes('traffic') ||
    text.includes('jam') ||
    text.includes('signal')
  ) {
    return 'Traffic complaint ke liye junction/location, issue type (signal failure/jam/accident), peak time, aur risk details dein. Category traffic rakhein; accident ya blockage ho to priority high karein.'
  }

  return 'Main abhi limited support mode me hoon. Complaint file karne ke liye 4 cheezein bhejein: issue, location, category (traffic/water/waste/lighting/emergency), priority (low/medium/high).'
}

const isLowConfidence = (result) => {
  if (!result) return true
  if (typeof result.confidence !== 'number') return false
  return result.confidence < 0.55
}

const createGeminiClient = () => {
  if (!process.env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY missing')
  return new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
}

const generateAssistantReply = async ({
  message,
  history = [],
  user,
  ragContext,
  personalization,
  attachment,
}) => {
  const genAI = createGeminiClient()

  const contextPrompt = buildContextPrompt({
    user,
    ragContext,
    personalization,
  })

  const chatHistory = buildGeminiHistory(history)

  let rawText = ''
  let lastError = null

  for (const modelName of getCandidateModels()) {
    try {
      const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction: `${SYSTEM_PROMPT}\n\n${ACTION_INSTRUCTION}\n\n${contextPrompt}`,
      })

      const chat = model.startChat({
        history: chatHistory,
        generationConfig: { temperature: 0.4, maxOutputTokens: 350 },
      })

      const result = await chat.sendMessage(
        buildMessageParts({ message, attachment })
      )
      rawText = result.response.text()
      if (rawText) break
    } catch (error) {
      lastError = error
      if (!isModelNotFoundError(error)) {
        break
      }
    }
  }

  if (!rawText) {
    if (lastError && isQuotaOrRateLimitError(lastError)) {
      return {
        reply: buildOfflineReply(message),
        action: null,
        confidence: 0.45,
      }
    }
    if (lastError && isModelNotFoundError(lastError)) {
      return {
        reply: buildOfflineReply(message),
        action: null,
        confidence: 0.45,
      }
    }
    if (lastError) throw lastError
    throw new Error('No response from Gemini')
  }

  const parsed = parseAssistantJson(rawText)
  if (!parsed) return { reply: rawText, action: null, confidence: 0.55 }

  const normalized = normalizeAssistantResponse(parsed, rawText)
  if (isLowConfidence(normalized) && !normalized.action) {
    normalized.action = {
      type: 'escalate_to_human',
      payload: { reason: 'Model confidence below threshold.' },
    }
  }

  return normalized
}

const streamAssistantReply = async function* ({
  message,
  history = [],
  user,
  ragContext,
  personalization,
}) {
  const genAI = createGeminiClient()
  const chatHistory = buildGeminiHistory(history)
  const contextPrompt = buildContextPrompt({
    user,
    ragContext,
    personalization,
  })
  const prompt = `${String(message || '')
    .trim()
    .slice(0, 1500)}\n\nRespond in plain text only.`

  let lastError = null
  for (const modelName of getCandidateModels()) {
    try {
      const model = genAI.getGenerativeModel({
        model: modelName,
        systemInstruction: `${STREAM_SYSTEM_PROMPT}\n\n${contextPrompt}`,
      })

      const chat = model.startChat({
        history: chatHistory,
        generationConfig: { temperature: 0.5, maxOutputTokens: 500 },
      })

      const result = await chat.sendMessageStream(prompt)
      for await (const chunk of result.stream) {
        const text = chunk.text()
        if (text) {
          yield text
        }
      }
      return
    } catch (error) {
      lastError = error
      if (!isModelNotFoundError(error)) {
        break
      }
    }
  }

  if (
    lastError &&
    (isQuotaOrRateLimitError(lastError) || isModelNotFoundError(lastError))
  ) {
    yield buildOfflineReply(message)
    return
  }

  if (lastError) {
    throw lastError
  }

  yield buildOfflineReply(message)
}

module.exports = { generateAssistantReply, streamAssistantReply }
