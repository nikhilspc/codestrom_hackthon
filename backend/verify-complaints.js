require('dotenv').config()
const mongoose = require('mongoose')
const Complaint = require('./models/Complaint')

;(async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI)
    console.log('Connected to MongoDB\n')

    const count = await Complaint.countDocuments()
    const complaints = await Complaint.find()
      .select('title createdBy status')
      .limit(5)

    console.log(`✅ Total Complaints in DB: ${count}`)
    console.log('\nSample Complaints:')
    complaints.forEach((c) => {
      console.log(`  - ${c.title} (Status: ${c.status})`)
    })

    process.exit(0)
  } catch (error) {
    console.error('Error:', error.message)
    process.exit(1)
  }
})()
