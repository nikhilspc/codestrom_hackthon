const express = require('express')
const multer = require('multer')
const auth = require('../middleware/auth')
const roleCheck = require('../middleware/roleCheck')
const {
  generateAssistantReply,
  streamAssistantReply,
} = require('../services/geminiService')
const { getRagContext } = require('../services/knowledgeService')
const Complaint = require('../models/Complaint')
const Incident = require('../models/Incident')
const Alert = require('../models/Alert')
const ActivityLog = require('../models/ActivityLog')

const router = express.Router()
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
})

const ALLOWED_CATEGORIES = new Set([
  'traffic',
  'water',
  'waste',
  'lighting',
  'emergency',
])
const ALLOWED_ZONES = new Set(['north', 'south', 'east', 'west', 'central'])
const ALLOWED_PRIORITIES = new Set(['low', 'medium', 'high'])
const ALLOWED_INCIDENT_TYPES = new Set([
  'fire',
  'accident',
  'crime',
  'flood',
  'gas-leak',
  'power-outage',
  'other',
])

const resolveComplaintPayload = (payload = {}) => {
  const title = (payload.title || '').trim()
  const description = (payload.description || '').trim()
  const location = (payload.location || '').trim()
  const category = (payload.category || '').toLowerCase().trim()
  const zone = (payload.zone || 'central').toLowerCase().trim()
  const priority = (payload.priority || 'medium').toLowerCase().trim()

  if (!title || title.length < 5)
    return { error: 'Complaint title should be at least 5 characters.' }
  if (!description || description.length < 10)
    return { error: 'Complaint description should be at least 10 characters.' }
  if (!location) return { error: 'Complaint location is required.' }
  if (!ALLOWED_CATEGORIES.has(category))
    return { error: 'Complaint category is invalid.' }

  return {
    data: {
      title,
      description,
      location,
      category,
      zone: ALLOWED_ZONES.has(zone) ? zone : 'central',
      priority: ALLOWED_PRIORITIES.has(priority) ? priority : 'medium',
    },
  }
}

const createComplaintFromAssistant = async (payload, user) => {
  const result = resolveComplaintPayload(payload)
  if (result.error) return { error: result.error }

  const complaint = new Complaint({
    ...result.data,
    createdBy: user.id,
  })
  await complaint.save()

  await Alert.create({
    type: complaint.category === 'emergency' ? 'critical' : 'info',
    module: complaint.category,
    title: `New Complaint: ${complaint.title}`,
    message: `Citizen filed a ${complaint.category} complaint at ${complaint.location}. Priority: ${complaint.priority}.`,
    priority: complaint.priority,
    relatedId: complaint._id,
  })

  await ActivityLog.create({
    userId: user.id,
    userName: user.name,
    action: 'Filed Complaint via Assistant',
    module: 'complaints',
    details: `"${complaint.title}" — category: ${complaint.category}, priority: ${complaint.priority}`,
  })

  return { complaint }
}

const parseHistoryInput = (historyValue) => {
  if (Array.isArray(historyValue)) return historyValue
  if (typeof historyValue !== 'string' || !historyValue.trim()) return []

  try {
    const parsed = JSON.parse(historyValue)
    return Array.isArray(parsed) ? parsed : []
  } catch (error) {
    return []
  }
}

const buildAttachmentPayload = (file) => {
  if (!file) return null
  const allowed =
    file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/')
  if (!allowed)
    return {
      error: 'Only image/video files are supported in assistant uploads.',
    }

  return {
    name: file.originalname,
    mimeType: file.mimetype,
    dataBase64: file.buffer.toString('base64'),
  }
}

const getUserPersonalization = async (userId) => {
  const [totalComplaints, openComplaints, topZone, topCategory] =
    await Promise.all([
      Complaint.countDocuments({ createdBy: userId }),
      Complaint.countDocuments({
        createdBy: userId,
        status: { $ne: 'resolved' },
      }),
      Complaint.aggregate([
        { $match: { createdBy: userId } },
        { $group: { _id: '$zone', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 1 },
      ]),
      Complaint.aggregate([
        { $match: { createdBy: userId } },
        { $group: { _id: '$category', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 1 },
      ]),
    ])

  return {
    totalComplaints,
    openComplaints,
    preferredZone: topZone[0]?._id || null,
    frequentCategory: topCategory[0]?._id || null,
  }
}

const checkComplaintStatusFromAssistant = async (payload, user) => {
  const ticketId = String(payload?.ticketId || '').trim()
  if (!ticketId) return { error: 'Please provide ticket ID for status check.' }

  const complaint = await Complaint.findOne({
    _id: ticketId,
    createdBy: user.id,
  }).select('title status category priority location zone createdAt updatedAt')

  if (!complaint)
    return { error: 'No complaint found with this ticket ID in your account.' }
  return { complaint }
}

const updateComplaintFromAssistant = async (payload, user) => {
  const ticketId = String(payload?.ticketId || '').trim()
  if (!ticketId)
    return { error: 'Ticket ID is required to update complaint details.' }

  const complaint = await Complaint.findOne({
    _id: ticketId,
    createdBy: user.id,
  })
  if (!complaint) return { error: 'Complaint not found for this ticket ID.' }
  if (complaint.status === 'resolved') {
    return { error: 'Resolved complaints cannot be modified from assistant.' }
  }

  const updates = {}
  if (typeof payload.title === 'string' && payload.title.trim().length >= 5)
    updates.title = payload.title.trim()
  if (
    typeof payload.description === 'string' &&
    payload.description.trim().length >= 10
  )
    updates.description = payload.description.trim()
  if (typeof payload.location === 'string' && payload.location.trim())
    updates.location = payload.location.trim()

  const category = String(payload.category || '')
    .toLowerCase()
    .trim()
  if (category && ALLOWED_CATEGORIES.has(category)) updates.category = category

  const zone = String(payload.zone || '')
    .toLowerCase()
    .trim()
  if (zone && ALLOWED_ZONES.has(zone)) updates.zone = zone

  const priority = String(payload.priority || '')
    .toLowerCase()
    .trim()
  if (priority && ALLOWED_PRIORITIES.has(priority)) updates.priority = priority

  if (!Object.keys(updates).length) {
    return {
      error:
        'No valid update fields provided. Please include title/description/location/category/zone/priority.',
    }
  }

  Object.assign(complaint, updates)
  await complaint.save()

  await ActivityLog.create({
    userId: user.id,
    userName: user.name,
    action: 'Updated Complaint via Assistant',
    module: 'complaints',
    details: `Ticket ${complaint._id} updated fields: ${Object.keys(updates).join(', ')}`,
  })

  return { complaint }
}

const fetchNearbyIncidentsFromAssistant = async (payload, user) => {
  const zone = ALLOWED_ZONES.has(
    String(payload?.zone || '')
      .toLowerCase()
      .trim()
  )
    ? String(payload.zone).toLowerCase().trim()
    : null
  const type = ALLOWED_INCIDENT_TYPES.has(
    String(payload?.type || '')
      .toLowerCase()
      .trim()
  )
    ? String(payload.type).toLowerCase().trim()
    : null
  const location = String(payload?.location || '').trim()

  const filter = { status: { $in: ['open', 'in-progress'] } }
  if (zone) filter.zone = zone
  if (type) filter.type = type
  if (location) filter.location = { $regex: location, $options: 'i' }

  if (!zone && !type && !location) {
    const personal = await getUserPersonalization(user.id)
    if (personal.preferredZone && ALLOWED_ZONES.has(personal.preferredZone)) {
      filter.zone = personal.preferredZone
    }
  }

  const incidents = await Incident.find(filter)
    .select('title type location zone priority status createdAt')
    .sort({ priority: -1, createdAt: -1 })
    .limit(5)

  return { incidents }
}

const escalateToHumanQueue = async ({ reason, user, message }) => {
  const alert = await Alert.create({
    type: 'warning',
    module: 'system',
    title: 'Assistant Escalation Requested',
    message: `Citizen ${user.name} (${user.email}) needs human support. Reason: ${reason || 'Low confidence or ambiguous intent.'}. Message: ${String(message || '').slice(0, 220)}`,
    priority: 'medium',
  })

  await ActivityLog.create({
    userId: user.id,
    userName: user.name,
    action: 'Assistant Escalation Created',
    module: 'system',
    details: `Escalation alert ${alert._id} created for chat support`,
  })

  return alert
}

router.post(
  '/assistant',
  auth,
  roleCheck('user'),
  upload.single('attachment'),
  async (req, res, next) => {
    try {
      const { message } = req.body
      const history = parseHistoryInput(req.body.history)

      if (!message || typeof message !== 'string' || !message.trim()) {
        return res
          .status(400)
          .json({ success: false, message: 'Message is required.' })
      }

      if (message.trim().length > 1500) {
        return res
          .status(400)
          .json({
            success: false,
            message: 'Message is too long (max 1500 chars).',
          })
      }

      const attachment = buildAttachmentPayload(req.file)
      if (attachment?.error) {
        return res
          .status(400)
          .json({ success: false, message: attachment.error })
      }

      const [personalization, ragContext] = await Promise.all([
        getUserPersonalization(req.user.id),
        Promise.resolve(getRagContext({ query: message })),
      ])

      const assistantResult = await generateAssistantReply({
        message,
        history,
        user: req.user,
        ragContext,
        personalization,
        attachment,
      })

      let reply = assistantResult.reply
      let complaintCreated = null
      let statusResult = null
      let incidentResult = null
      let updatedComplaint = null
      let escalation = null

      if (assistantResult.action?.type === 'create_complaint') {
        const createResult = await createComplaintFromAssistant(
          assistantResult.action.payload,
          req.user
        )

        if (createResult.error) {
          reply = `${reply}\n\nComplaint create nahi ho paayi: ${createResult.error}`
        } else {
          complaintCreated = createResult.complaint
          reply = `${reply}\n\n✅ Complaint created successfully. Ticket ID: ${createResult.complaint._id}`
        }
      } else if (assistantResult.action?.type === 'check_complaint_status') {
        const result = await checkComplaintStatusFromAssistant(
          assistantResult.action.payload,
          req.user
        )
        if (result.error) {
          reply = `${reply}\n\nStatus lookup failed: ${result.error}`
        } else {
          statusResult = result.complaint
          reply = `${reply}\n\n🎫 ${result.complaint._id}\nStatus: ${result.complaint.status}\nCategory: ${result.complaint.category}\nPriority: ${result.complaint.priority}\nUpdated: ${new Date(result.complaint.updatedAt).toLocaleString()}`
        }
      } else if (assistantResult.action?.type === 'update_complaint') {
        const result = await updateComplaintFromAssistant(
          assistantResult.action.payload,
          req.user
        )
        if (result.error) {
          reply = `${reply}\n\nUpdate failed: ${result.error}`
        } else {
          updatedComplaint = result.complaint
          reply = `${reply}\n\n✅ Complaint updated: ${result.complaint._id}`
        }
      } else if (assistantResult.action?.type === 'fetch_nearby_incidents') {
        const result = await fetchNearbyIncidentsFromAssistant(
          assistantResult.action.payload,
          req.user
        )
        incidentResult = result.incidents
        if (!incidentResult.length) {
          reply = `${reply}\n\nNo active nearby incidents found currently.`
        } else {
          const lines = incidentResult.map(
            (item) =>
              `- ${item.type.toUpperCase()} | ${item.location} (${item.zone}) | ${item.status} | ${item.priority}`
          )
          reply = `${reply}\n\nNearby incidents:\n${lines.join('\n')}`
        }
      }

      if (
        assistantResult.action?.type === 'escalate_to_human' ||
        (assistantResult.confidence ?? 1) < 0.55
      ) {
        escalation = await escalateToHumanQueue({
          reason: assistantResult.action?.payload?.reason,
          user: req.user,
          message,
        })
        reply = `${reply}\n\n👤 Human support escalation raised. Team will review shortly.`
      }

      return res.json({
        success: true,
        data: {
          reply,
          confidence: assistantResult.confidence,
          model: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
          ragSources: ragContext.citations,
          personalization,
          escalation: escalation
            ? {
                alertId: escalation._id,
                status: 'queued',
              }
            : null,
          complaintCreated: complaintCreated
            ? {
                id: complaintCreated._id,
                title: complaintCreated.title,
                status: complaintCreated.status,
                category: complaintCreated.category,
                priority: complaintCreated.priority,
                location: complaintCreated.location,
                zone: complaintCreated.zone,
                createdAt: complaintCreated.createdAt,
              }
            : null,
          complaintStatus: statusResult
            ? {
                id: statusResult._id,
                title: statusResult.title,
                status: statusResult.status,
                category: statusResult.category,
                priority: statusResult.priority,
                location: statusResult.location,
                zone: statusResult.zone,
                createdAt: statusResult.createdAt,
                updatedAt: statusResult.updatedAt,
              }
            : null,
          complaintUpdated: updatedComplaint
            ? {
                id: updatedComplaint._id,
                title: updatedComplaint.title,
                status: updatedComplaint.status,
                category: updatedComplaint.category,
                priority: updatedComplaint.priority,
                location: updatedComplaint.location,
                zone: updatedComplaint.zone,
                updatedAt: updatedComplaint.updatedAt,
              }
            : null,
          nearbyIncidents: incidentResult
            ? incidentResult.map((item) => ({
                id: item._id,
                title: item.title,
                type: item.type,
                location: item.location,
                zone: item.zone,
                priority: item.priority,
                status: item.status,
                createdAt: item.createdAt,
              }))
            : null,
        },
      })
    } catch (error) {
      return next(error)
    }
  }
)

router.post(
  '/assistant/stream',
  auth,
  roleCheck('user'),
  async (req, res, next) => {
    try {
      const { message, history } = req.body

      if (!message || typeof message !== 'string' || !message.trim()) {
        return res
          .status(400)
          .json({ success: false, message: 'Message is required.' })
      }

      if (message.trim().length > 1500) {
        return res
          .status(400)
          .json({
            success: false,
            message: 'Message is too long (max 1500 chars).',
          })
      }

      const parsedHistory = parseHistoryInput(history)
      const [personalization, ragContext] = await Promise.all([
        getUserPersonalization(req.user.id),
        Promise.resolve(getRagContext({ query: message })),
      ])

      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.setHeader('Transfer-Encoding', 'chunked')
      res.setHeader('Cache-Control', 'no-cache')

      for await (const chunk of streamAssistantReply({
        message,
        history: parsedHistory,
        user: req.user,
        ragContext,
        personalization,
      })) {
        res.write(chunk)
      }

      res.end()
    } catch (error) {
      if (!res.headersSent) return next(error)
      res.end('\n\nAssistant stream ended with an error.')
    }
  }
)

module.exports = router
