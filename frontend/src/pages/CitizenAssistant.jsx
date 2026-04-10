import { useState } from 'react'
import { chatAPI } from '../services/api'
import { useAuth } from '../context/AuthContext'
import {
  Bot,
  Send,
  User,
  Sparkles,
  RotateCcw,
  Paperclip,
  X,
} from 'lucide-react'
import './ModulePage.css'
import './CitizenAssistant.css'

const QUICK_PROMPTS = [
  'Meri taraf se complaint create karo: 3 din se Sector 21 market me pani leak ho raha hai, category water, priority high.',
  'Pani leakage complaint kaise file karun?',
  'Street light kharab ho to kya details deni chahiye?',
  'Emergency complaint ko high priority kaise mark karun?',
  'Meri complaint status kaise check karun?',
]

const buildHistoryForApi = (messages = []) => {
  const history = messages
    .filter(
      (item) => item && typeof item.content === 'string' && item.content.trim()
    )
    .slice(-8)

  while (history.length && history[0].role !== 'user') {
    history.shift()
  }

  return history
}

const CitizenAssistant = () => {
  const { user } = useAuth()
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content:
        'Namaste! Main SmartCity Chat Support Assistant hoon. Aap complaint filing, category selection, priority aur tracking mein help le sakte hain.',
    },
  ])
  const [input, setInput] = useState('')
  const [selectedFile, setSelectedFile] = useState(null)
  const [sending, setSending] = useState(false)

  const shouldUseActionMode = (text, hasFile) => {
    if (hasFile) return true
    const value = String(text || '').toLowerCase()
    return /(create|file|register|status|ticket|update|nearby|incident|complaint)/.test(
      value
    )
  }

  const pushAssistantMeta = (data) => {
    if (!data) return

    setMessages((prev) => {
      const next = [...prev]

      if (data.complaintCreated?.id) {
        next.push({
          role: 'assistant',
          content: `Ticket: ${data.complaintCreated.id}\nCategory: ${data.complaintCreated.category}\nPriority: ${data.complaintCreated.priority}\nStatus: ${data.complaintCreated.status}`,
        })
      }

      if (data.complaintStatus?.id) {
        next.push({
          role: 'assistant',
          content: `Status Result\nTicket: ${data.complaintStatus.id}\nStatus: ${data.complaintStatus.status}\nPriority: ${data.complaintStatus.priority}`,
        })
      }

      if (data.complaintUpdated?.id) {
        next.push({
          role: 'assistant',
          content: `Updated Ticket: ${data.complaintUpdated.id}\nCategory: ${data.complaintUpdated.category}\nPriority: ${data.complaintUpdated.priority}`,
        })
      }

      if (Array.isArray(data.nearbyIncidents) && data.nearbyIncidents.length) {
        const lines = data.nearbyIncidents.map(
          (item) =>
            `- ${item.type.toUpperCase()} | ${item.location} | ${item.status}`
        )
        next.push({
          role: 'assistant',
          content: `Nearby Incidents\n${lines.join('\n')}`,
        })
      }

      if (Array.isArray(data.ragSources) && data.ragSources.length) {
        next.push({
          role: 'assistant',
          content: `Grounded sources: ${data.ragSources.join(', ')}`,
        })
      }

      if (data.escalation?.alertId) {
        next.push({
          role: 'assistant',
          content: `Human support escalation queued. Ref: ${data.escalation.alertId}`,
        })
      }

      return next
    })
  }

  const streamAssistantText = async ({ text, history }) => {
    const reader = await chatAPI.streamAssistant({ message: text, history })
    const decoder = new TextDecoder('utf-8')
    let streamText = ''

    setMessages((prev) => [...prev, { role: 'assistant', content: '' }])

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      streamText += decoder.decode(value, { stream: true })

      setMessages((prev) => {
        const next = [...prev]
        const lastIndex = next.length - 1
        if (lastIndex >= 0 && next[lastIndex].role === 'assistant') {
          next[lastIndex] = { ...next[lastIndex], content: streamText }
        }
        return next
      })
    }

    if (!streamText.trim()) {
      setMessages((prev) => {
        const next = [...prev]
        const lastIndex = next.length - 1
        if (lastIndex >= 0 && next[lastIndex].role === 'assistant') {
          next[lastIndex] = {
            ...next[lastIndex],
            content: 'Assistant stream ended without response.',
          }
        }
        return next
      })
    }
  }

  const sendMessage = async (messageText) => {
    const text = messageText.trim()
    if (!text || sending) return

    const userMessage = { role: 'user', content: text }
    const updatedMessages = [...messages, userMessage]
    setMessages(updatedMessages)
    setInput('')
    setSending(true)

    try {
      const history = buildHistoryForApi(messages)
      const useActionMode = shouldUseActionMode(text, Boolean(selectedFile))

      if (useActionMode) {
        const payload = new FormData()
        payload.append('message', text)
        payload.append('history', JSON.stringify(history))
        if (selectedFile) payload.append('attachment', selectedFile)

        const response = await chatAPI.askAssistant(payload)
        const data = response.data?.data
        const reply = data?.reply || 'Sorry, assistant se response nahi aaya.'

        setMessages((prev) => [...prev, { role: 'assistant', content: reply }])
        pushAssistantMeta(data)
      } else {
        await streamAssistantText({ text, history })
      }
    } catch (error) {
      const errorMessage =
        error?.response?.data?.message ||
        error?.message ||
        'Assistant service abhi unavailable hai. Thodi der baad try karein.'
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: errorMessage },
      ])
    } finally {
      setSelectedFile(null)
      setSending(false)
    }
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    await sendMessage(input)
  }

  const handleReset = () => {
    setMessages([
      {
        role: 'assistant',
        content: `Fresh chat start ho gaya ${user?.name ? `${user.name.split(' ')[0]}, ` : ''}aap apna query bhej sakte hain.`,
      },
    ])
    setInput('')
    setSelectedFile(null)
  }

  const handleFileChange = (event) => {
    const file = event.target.files?.[0]
    if (!file) {
      setSelectedFile(null)
      return
    }

    const allowed =
      file.type.startsWith('image/') || file.type.startsWith('video/')
    if (!allowed) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: 'Only image/video uploads are supported.',
        },
      ])
      event.target.value = ''
      return
    }

    if (file.size > 8 * 1024 * 1024) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: 'File too large. Max upload size is 8 MB.',
        },
      ])
      event.target.value = ''
      return
    }

    setSelectedFile(file)
  }

  return (
    <div className="module-page assistant-page animate-fade-in">
      <div className="page-header">
        <div>
          <h1>🤖 Smart City Chat Support</h1>
          <p>Citizen help desk for complaint filing and tracking</p>
        </div>
        <div className="header-actions">
          <button className="btn btn-outline" onClick={handleReset}>
            <RotateCcw size={14} /> New Chat
          </button>
        </div>
      </div>

      <div className="assistant-layout">
        <section className="assistant-chat-card card">
          <div className="assistant-chat-header">
            <div className="assistant-badge">
              <Bot size={16} /> Gemini AI Assistant
            </div>
            <span className="assistant-status">Online</span>
          </div>

          <div className="assistant-messages">
            {messages.map((message, index) => (
              <div
                key={`${message.role}-${index}`}
                className={`assistant-message-row ${message.role === 'user' ? 'user' : 'assistant'}`}
              >
                <div className="assistant-avatar">
                  {message.role === 'user' ? (
                    <User size={14} />
                  ) : (
                    <Sparkles size={14} />
                  )}
                </div>
                <div className="assistant-bubble">{message.content}</div>
              </div>
            ))}
            {sending && (
              <div className="assistant-message-row assistant">
                <div className="assistant-avatar">
                  <Sparkles size={14} />
                </div>
                <div className="assistant-bubble typing">Typing...</div>
              </div>
            )}
          </div>

          <form className="assistant-input" onSubmit={handleSubmit}>
            <textarea
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="Apna sawal likhiye..."
              rows={2}
              maxLength={1500}
            />
            <div className="assistant-input-actions">
              <label className="btn btn-outline file-btn">
                <Paperclip size={14} /> Attach
                <input
                  type="file"
                  accept="image/*,video/*"
                  onChange={handleFileChange}
                  disabled={sending}
                />
              </label>
              {selectedFile && (
                <div className="selected-file-chip">
                  <span>{selectedFile.name}</span>
                  <button
                    type="button"
                    className="remove-file-btn"
                    onClick={() => setSelectedFile(null)}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={sending || !input.trim()}
            >
              <Send size={14} /> Send
            </button>
          </form>
        </section>

        <aside className="assistant-side card">
          <h3>Quick Prompts</h3>
          <div className="prompt-list">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                className="prompt-chip"
                onClick={() => sendMessage(prompt)}
                disabled={sending}
              >
                {prompt}
              </button>
            ))}
          </div>
          <div className="assistant-tip">
            <strong>Tip:</strong> Location, category aur issue details dene se
            better answer milta hai. Action requests (create/status/update) auto
            backend flow trigger karte hain.
          </div>
        </aside>
      </div>
    </div>
  )
}

export default CitizenAssistant
