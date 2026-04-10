const express = require('express')
const auth = require('../middleware/auth')
const predictionService = require('../services/predictionService')
const trafficService = require('../services/trafficService')
const wasteService = require('../services/wasteService')
const waterService = require('../services/waterService')
const lightingService = require('../services/lightingService')
const { generateAssistantReply } = require('../services/geminiService')
const { getRagContext } = require('../services/knowledgeService')
const Complaint = require('../models/Complaint')
const Incident = require('../models/Incident')
const Alert = require('../models/Alert')
const ActivityLog = require('../models/ActivityLog')

const router = express.Router()

const MODULE_OPTIONS = {
  dashboard: [
    {
      id: 'city_health_score',
      label: 'City Health Score',
      requiresZone: false,
      roles: ['admin', 'operator', 'user'],
    },
    {
      id: 'run_predictions',
      label: 'Run Predictive Alerts',
      requiresZone: false,
      roles: ['admin', 'operator'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: false,
      roles: ['admin', 'operator', 'user'],
    },
  ],
  traffic: [
    {
      id: 'predict_congestion',
      label: 'Predict Congestion',
      requiresZone: true,
      roles: ['admin', 'operator'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: true,
      roles: ['admin', 'operator', 'user'],
    },
  ],
  waste: [
    {
      id: 'optimize_routes',
      label: 'Optimize Routes',
      requiresZone: true,
      roles: ['admin', 'operator'],
    },
    {
      id: 'detect_missed_pickups',
      label: 'Detect Missed Pickups',
      requiresZone: false,
      roles: ['admin', 'operator'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: true,
      roles: ['admin', 'operator', 'user'],
    },
  ],
  water: [
    {
      id: 'analyze_zone',
      label: 'Analyze Zone',
      requiresZone: true,
      roles: ['admin', 'operator'],
    },
    {
      id: 'zone_analytics',
      label: 'Zone Analytics',
      requiresZone: true,
      roles: ['admin', 'operator'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: true,
      roles: ['admin', 'operator', 'user'],
    },
  ],
  lighting: [
    {
      id: 'auto_toggle_lights',
      label: 'Auto Toggle Lights',
      requiresZone: false,
      roles: ['admin', 'operator'],
    },
    {
      id: 'detect_faults',
      label: 'Detect Faults',
      requiresZone: false,
      roles: ['admin', 'operator'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: true,
      roles: ['admin', 'operator', 'user'],
    },
  ],
  incidents: [
    {
      id: 'nearby_active_incidents',
      label: 'Nearby Active Incidents',
      requiresZone: true,
      roles: ['admin', 'operator', 'user'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: true,
      roles: ['admin', 'operator', 'user'],
    },
  ],
  complaints: [
    {
      id: 'check_overdue',
      label: 'Check Overdue',
      requiresZone: false,
      roles: ['admin'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: true,
      roles: ['admin', 'operator', 'user'],
    },
  ],
  alerts: [
    {
      id: 'alert_pressure_summary',
      label: 'Alert Pressure Summary',
      requiresZone: false,
      roles: ['admin', 'operator'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: false,
      roles: ['admin', 'operator', 'user'],
    },
  ],
  logs: [
    {
      id: 'activity_summary',
      label: 'Activity Summary',
      requiresZone: false,
      roles: ['admin'],
    },
    {
      id: 'gemini_brief',
      label: 'Gemini Brief',
      requiresZone: false,
      roles: ['admin', 'operator'],
    },
  ],
}

const getAvailableOptions = (moduleKey, role) => {
  const list = MODULE_OPTIONS[moduleKey] || []
  return list.filter((item) => item.roles.includes(role))
}

const getActionDefinition = (moduleKey, actionId) => {
  const list = MODULE_OPTIONS[moduleKey] || []
  return list.find((item) => item.id === actionId) || null
}

const buildGeminiPrompt = async ({ moduleKey, zone }) => {
  const safeZone = zone || 'central'

  if (moduleKey === 'traffic') {
    const prediction = await trafficService.predictCongestion(safeZone)
    return `Give a concise operations brief for traffic in zone ${safeZone}. Predicted congestion: ${prediction}. Include 2 practical actions.`
  }

  if (moduleKey === 'waste') {
    const optimized = await wasteService.optimizeRoutes(safeZone)
    return `Give a concise waste operations brief for zone ${safeZone}. Optimized route groups: ${optimized.routes?.length || 0}, bins included: ${optimized.totalBins || 0}.`
  }

  if (moduleKey === 'water') {
    const analysis = await waterService.analyzeUsage(safeZone)
    return `Give a concise water operations brief for zone ${safeZone}. Total usage: ${analysis.totalUsage}, leaks: ${analysis.leaks.length}.`
  }

  if (moduleKey === 'lighting') {
    const faults = await lightingService.detectFaults()
    return `Give a concise lighting operations brief. Faulty lights detected: ${faults.length}. Include maintenance priority guidance.`
  }

  if (moduleKey === 'incidents') {
    const incidents = await Incident.find({
      status: { $in: ['open', 'in-progress'] },
      zone: safeZone,
    })
      .sort({ priority: -1, createdAt: -1 })
      .limit(5)
    return `Give a concise incident risk brief for zone ${safeZone}. Active incidents count: ${incidents.length}.`
  }

  if (moduleKey === 'complaints') {
    const total = await Complaint.countDocuments()
    const overdue = await Complaint.countDocuments({
      isOverdue: true,
      status: { $ne: 'resolved' },
    })
    return `Give a concise complaint management brief. Total complaints: ${total}, overdue unresolved: ${overdue}.`
  }

  if (moduleKey === 'alerts') {
    const unread = await Alert.countDocuments({ read: false })
    const criticalUnread = await Alert.countDocuments({
      read: false,
      priority: { $in: ['high', 'critical'] },
    })
    return `Give a concise alert triage brief. Unread alerts: ${unread}, critical/high unread: ${criticalUnread}.`
  }

  if (moduleKey === 'logs') {
    const last24h = await ActivityLog.countDocuments({
      createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    })
    return `Give a concise system activity brief. Total actions in last 24 hours: ${last24h}.`
  }

  const health = await predictionService.calculateCityHealthScore()
  return `Give a concise city operations brief. Current city health score: ${health.score ?? 'unavailable'}.`
}

router.get('/options/:module', auth, async (req, res) => {
  const moduleKey = String(req.params.module || '').toLowerCase()
  const options = getAvailableOptions(moduleKey, req.user.role)

  return res.json({
    success: true,
    data: {
      module: moduleKey,
      options,
    },
  })
})

router.post('/execute', auth, async (req, res, next) => {
  try {
    const moduleKey = String(req.body.module || '').toLowerCase()
    const actionId = String(req.body.action || '').toLowerCase()
    const zone = String(req.body.zone || '').toLowerCase() || 'central'

    const definition = getActionDefinition(moduleKey, actionId)
    if (!definition) {
      return res
        .status(400)
        .json({ success: false, message: 'Unknown AI action.' })
    }

    if (!definition.roles.includes(req.user.role)) {
      return res
        .status(403)
        .json({
          success: false,
          message: 'You are not allowed to run this AI action.',
        })
    }

    let result

    switch (actionId) {
      case 'city_health_score':
        result = await predictionService.calculateCityHealthScore()
        break
      case 'run_predictions':
        result = await predictionService.generatePredictiveAlerts()
        break
      case 'predict_congestion':
        result = {
          zone,
          prediction: await trafficService.predictCongestion(zone),
        }
        break
      case 'optimize_routes':
        result = await wasteService.optimizeRoutes(zone)
        break
      case 'detect_missed_pickups':
        result = await wasteService.detectMissedPickups()
        break
      case 'analyze_zone':
        result = await waterService.analyzeUsage(zone)
        break
      case 'zone_analytics':
        result = await waterService.getAnalytics(zone)
        break
      case 'auto_toggle_lights':
        result = await lightingService.autoToggleLights()
        break
      case 'detect_faults':
        result = await lightingService.detectFaults()
        break
      case 'nearby_active_incidents':
        result = await Incident.find({
          zone,
          status: { $in: ['open', 'in-progress'] },
        })
          .select('title type location zone priority status createdAt')
          .sort({ priority: -1, createdAt: -1 })
          .limit(5)
        break
      case 'check_overdue': {
        const now = new Date()
        const updated = await Complaint.updateMany(
          {
            deadline: { $lt: now },
            status: { $ne: 'resolved' },
            isOverdue: false,
          },
          { $set: { isOverdue: true } }
        )
        result = { modifiedCount: updated.modifiedCount }
        break
      }
      case 'alert_pressure_summary': {
        const [totalUnread, criticalUnread, predictions] = await Promise.all([
          Alert.countDocuments({ read: false }),
          Alert.countDocuments({
            read: false,
            priority: { $in: ['high', 'critical'] },
          }),
          Alert.countDocuments({ type: 'prediction' }),
        ])
        result = { totalUnread, criticalUnread, predictions }
        break
      }
      case 'activity_summary': {
        const [totalLast24h, byModule] = await Promise.all([
          ActivityLog.countDocuments({
            createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
          }),
          ActivityLog.aggregate([
            {
              $match: {
                createdAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
              },
            },
            { $group: { _id: '$module', count: { $sum: 1 } } },
            { $sort: { count: -1 } },
            { $limit: 6 },
          ]),
        ])
        result = { totalLast24h, byModule }
        break
      }
      case 'gemini_brief': {
        const prompt = await buildGeminiPrompt({ moduleKey, zone })
        const ragContext = getRagContext({
          query: `${moduleKey} operations brief ${zone}`,
        })
        const reply = await generateAssistantReply({
          message: prompt,
          history: [],
          user: req.user,
          ragContext,
          personalization: null,
        })
        result = { reply: reply.reply, confidence: reply.confidence }
        break
      }
      default:
        return res
          .status(400)
          .json({ success: false, message: 'Unsupported AI action.' })
    }

    await ActivityLog.create({
      userId: req.user.id,
      userName: req.user.name,
      action: `AI Action Executed: ${actionId}`,
      module: moduleKey === 'dashboard' ? 'dashboard' : moduleKey,
      details: `AI action ${actionId} executed${zone ? ` for zone ${zone}` : ''}`,
    })

    return res.json({
      success: true,
      data: {
        module: moduleKey,
        action: actionId,
        zone,
        result,
        executedAt: new Date().toISOString(),
      },
    })
  } catch (error) {
    return next(error)
  }
})

module.exports = router
