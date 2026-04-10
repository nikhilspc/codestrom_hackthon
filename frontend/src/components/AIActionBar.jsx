import { useEffect, useMemo, useState } from 'react'
import { aiAPI } from '../services/api'
import { Brain, Sparkles, LoaderCircle } from 'lucide-react'

const prettyResult = (payload) => {
  if (payload === null || typeof payload === 'undefined') return 'No result.'
  if (typeof payload === 'string') return payload
  if (payload.reply)
    return `${payload.reply}${payload.confidence ? `\nConfidence: ${Math.round(payload.confidence * 100)}%` : ''}`
  if (payload.prediction) return `Prediction: ${payload.prediction}`
  if (typeof payload.modifiedCount === 'number')
    return `Updated complaints: ${payload.modifiedCount}`
  if (typeof payload.totalUnread === 'number')
    return `Unread: ${payload.totalUnread} | Critical unread: ${payload.criticalUnread} | Prediction alerts: ${payload.predictions}`
  if (typeof payload.totalLast24h === 'number')
    return `Activity in last 24h: ${payload.totalLast24h}`
  if (Array.isArray(payload)) return `${payload.length} records returned.`
  return JSON.stringify(payload, null, 2)
}

const AIActionBar = ({ moduleKey, zone, onActionComplete }) => {
  const [options, setOptions] = useState([])
  const [loading, setLoading] = useState(true)
  const [runningId, setRunningId] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const [meta, setMeta] = useState(null)

  useEffect(() => {
    let mounted = true

    const load = async () => {
      setLoading(true)
      setError('')
      try {
        const response = await aiAPI.getOptions(moduleKey)
        if (!mounted) return
        setOptions(response.data?.data?.options || [])
      } catch (err) {
        if (!mounted) return
        setError(err?.response?.data?.message || 'Failed to load AI options.')
      } finally {
        if (mounted) setLoading(false)
      }
    }

    load()
    return () => {
      mounted = false
    }
  }, [moduleKey])

  const visibleZone = useMemo(() => {
    const value = String(zone || '')
      .toLowerCase()
      .trim()
    return value || ''
  }, [zone])

  const runAction = async (option) => {
    setError('')
    setResult('')
    setMeta(null)
    setRunningId(option.id)

    try {
      let selectedZone = visibleZone
      if (option.requiresZone && !selectedZone) {
        selectedZone = String(
          window.prompt(
            'Enter zone: north/south/east/west/central',
            'central'
          ) || ''
        )
          .toLowerCase()
          .trim()
      }

      if (option.requiresZone && !selectedZone) {
        throw new Error('Zone is required for this AI action.')
      }

      const response = await aiAPI.execute({
        module: moduleKey,
        action: option.id,
        zone: selectedZone || undefined,
      })

      const data = response.data?.data
      setResult(prettyResult(data?.result))
      setMeta(data)

      if (typeof onActionComplete === 'function') {
        onActionComplete(data)
      }
    } catch (err) {
      setError(
        err?.response?.data?.message || err?.message || 'AI action failed.'
      )
    } finally {
      setRunningId('')
    }
  }

  if (loading) {
    return (
      <div className="ai-actions-bar card mb-1">
        <div className="ai-actions-title">
          <Brain size={16} /> AI Tools
        </div>
        <div className="ai-actions-loading">
          <LoaderCircle size={14} className="spin-icon" /> Loading AI options...
        </div>
      </div>
    )
  }

  if (!options.length) return null

  return (
    <div className="ai-actions-bar card mb-1">
      <div className="ai-actions-header-row">
        <div className="ai-actions-title">
          <Brain size={16} /> AI Tools
        </div>
        {visibleZone && (
          <span className="ai-zone-chip">Zone: {visibleZone}</span>
        )}
      </div>

      <div className="ai-actions-buttons">
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            className="btn btn-outline ai-action-btn"
            disabled={Boolean(runningId)}
            onClick={() => runAction(option)}
          >
            {runningId === option.id ? (
              <LoaderCircle size={13} className="spin-icon" />
            ) : (
              <Sparkles size={13} />
            )}
            {option.label}
          </button>
        ))}
      </div>

      {error && <div className="ai-action-error">{error}</div>}
      {result && (
        <div className="ai-action-result">
          <div className="ai-action-result-top">Last AI Result</div>
          <pre>{result}</pre>
          {meta?.executedAt && (
            <span className="ai-action-time">
              {new Date(meta.executedAt).toLocaleString()}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

export default AIActionBar
