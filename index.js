require('dotenv').config()
const { WakaTimeClient, RANGE } = require('wakatime-client')
const dayjs = require('dayjs')
const { Octokit } = require('@octokit/rest')
const Axios = require('axios')
const utc = require('dayjs/plugin/utc')
const timezone = require('dayjs/plugin/timezone')
dayjs.extend(utc)
dayjs.extend(timezone)

const { WAKATIME_API_KEY, GH_TOKEN, GIST_ID, SCU_KEY, START_DATE, END_DATE } = process.env
const MAX_ATTEMPTS = 3
const WAIT_MS = 5000
const TIMEOUT_MS = 30000
const BASE_URL = 'https://wakatime.com/api/v1'
const summariesApi = `${BASE_URL}/users/current/summaries`

const wakatime = new WakaTimeClient(WAKATIME_API_KEY)
const octokit = new Octokit({
  auth: `token ${GH_TOKEN}`,
  request: { timeout: TIMEOUT_MS }
})

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function getItemContent(title, content) {
  let itemContent = `#### ${title} \n`
  content.forEach(item => {
    itemContent += `* ${item.name}: ${item.text} \n`
  })
  return itemContent
}

function getMessageContent(date, summary) {
  if (summary.length > 0) {
    const { projects, grand_total, languages, categories, editors } = summary[0]

    return `## Wakatime Daily Report\nTotal: ${grand_total.text}\n${getItemContent(
      'Projects',
      projects
    )}\n${getItemContent('Languages', languages)}\n${getItemContent(
      'Editors',
      editors
    )}\n${getItemContent('Categories', categories)}\n`
  }
}

function getMySummary(date) {
  return Axios.get(summariesApi, {
    params: {
      start: date,
      end: date,
      api_key: WAKATIME_API_KEY // an OAuth token from https://wakatime.com/oauth
    },
    timeout: TIMEOUT_MS
  }).then(response => response.data)
}

async function updateGist(date, content) {
  await octokit.gists.update({
    gist_id: GIST_ID,
    files: {
      [`summaries_${date}.json`]: {
        content: JSON.stringify(content)
      }
    }
  })
}

async function withRetry(label, task) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await task()
    } catch (error) {
      const { status, data } = error.response || error
      const reason = (data && data.error) || ''
      console.error(`${label}, attempt ${attempt} of ${MAX_ATTEMPTS}: ${error.message} ${reason}`)
      const refused = status >= 400 && status <= 404 // trying again will not help
      if (refused || attempt === MAX_ATTEMPTS) throw error
      await sleep(WAIT_MS * attempt)
    }
  }
}

function getDates() {
  const yesterday = dayjs()
    .tz('Australia/Sydney')
    .subtract(1, 'day')
    .format('YYYY-MM-DD')
  const start = START_DATE || yesterday
  const end = END_DATE || yesterday
  const isDate = date => dayjs.utc(date).format('YYYY-MM-DD') === date
  if (!isDate(start) || !isDate(end) || start > end || end > yesterday) {
    throw new Error(`Bad date range: ${start} to ${end}`)
  }
  const dates = []
  for (let day = dayjs.utc(start); day.format('YYYY-MM-DD') <= end; day = day.add(1, 'day')) {
    dates.push(day.format('YYYY-MM-DD'))
  }
  return dates
}

async function saveDay(date) {
  const { data } = await withRetry(`Read ${date}`, () => getMySummary(date))
  if (!Array.isArray(data) || data.length !== 1 || data[0].range.date !== date) {
    throw new Error(`WakaTime did not return exactly one summary for ${date}`)
  }
  await withRetry(`Save ${date}`, () => updateGist(date, data))
  console.log(`Saved ${date}`)
}

async function main() {
  const failed = []
  for (const date of getDates()) {
    try {
      await saveDay(date)
    } catch (error) {
      console.error(`${date} not saved: ${error.message}`)
      failed.push(date)
    }
    await sleep(1000)
  }
  if (failed.length > 0) throw new Error(`Days not saved: ${failed.join(', ')}`)
}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
