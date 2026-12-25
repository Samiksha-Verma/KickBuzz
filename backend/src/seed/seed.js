const bcrypt = require('bcrypt');
const { connectDB, disconnectDB } = require('../config/db');
const env = require('../config/env');
const User = require('../models/User');
const Match = require('../models/Match');

const DEMO_ROSTERS = {
  teamA: [
    'Yashasvi Jaiswal',
    'Shubman Gill',
    'Virat Kohli',
    'Suryakumar Yadav',
    'Rishabh Pant',
    'Hardik Pandya',
    'Ravindra Jadeja',
    'Axar Patel',
    'Jasprit Bumrah',
    'Arshdeep Singh',
    'Kuldeep Yadav',
  ],
  teamB: [
    'Travis Head',
    'David Warner',
    'Mitchell Marsh',
    'Glenn Maxwell',
    'Marcus Stoinis',
    'Tim David',
    'Josh Inglis',
    'Pat Cummins',
    'Mitchell Starc',
    'Adam Zampa',
    'Josh Hazlewood',
  ],
  bowlersA: ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Ravindra Jadeja'],
  bowlersB: ['Mitchell Starc', 'Pat Cummins', 'Josh Hazlewood', 'Adam Zampa', 'Marcus Stoinis'],
};

function buildDemoMatchDoc() {
  return {
    _id: 'demo',
    name: 'India vs Australia · 2nd T20I',
    format: 'T20I',
    venue: 'Melbourne Cricket Ground',
    scheduledAt: new Date(),
    maxOvers: 20,
    status: 'live',
    teamA: {
      name: 'India',
      shortName: 'IND',
      score: 0,
      wickets: 0,
      legalBalls: 0,
    },
    teamB: {
      name: 'Australia',
      shortName: 'AUS',
      score: 0,
      wickets: 0,
      legalBalls: 0,
    },
    currentInnings: 1,
    battingTeam: 'teamA',
    score: 0,
    wickets: 0,
    legalBalls: 0,
    target: null,
    resultText: null,
    lastSeq: 0,
    autoStart: true,
    autoResetOnComplete: true,
    currentCycle: 1,
    completedCycles: [],
    simulatorStatus: 'stopped',
    simulatorIntervalMs: 3000,
    lastBallAt: null,
    roster: DEMO_ROSTERS,
    currentPlayers: {
      striker: DEMO_ROSTERS.teamA[0],
      nonStriker: DEMO_ROSTERS.teamA[1],
      bowler: DEMO_ROSTERS.bowlersB[0],
      nextBatterIndex: 2,
    },
    battingStats: [
      { name: DEMO_ROSTERS.teamA[0], runs: 0, balls: 0, fours: 0, sixes: 0, isOut: false, dismissalText: 'not out', innings: 1 },
      { name: DEMO_ROSTERS.teamA[1], runs: 0, balls: 0, fours: 0, sixes: 0, isOut: false, dismissalText: 'not out', innings: 1 },
    ],
    bowlingStats: [
      { name: DEMO_ROSTERS.bowlersB[0], legalBalls: 0, maidens: 0, runsConceded: 0, wickets: 0, innings: 1 },
    ],
    fallOfWickets: [],
  };
}

function buildAdditionalMatches() {
  const now = Date.now();
  return [
    {
      _id: 'eng-sa-3rd-odi',
      name: 'England vs South Africa · 3rd ODI',
      format: 'ODI',
      venue: "Lord's, London",
      scheduledAt: new Date(now + 1000 * 60 * 60 * 3),
      maxOvers: 50,
      status: 'upcoming',
      teamA: { name: 'England', shortName: 'ENG', score: 0, wickets: 0, legalBalls: 0 },
      teamB: { name: 'South Africa', shortName: 'SA', score: 0, wickets: 0, legalBalls: 0 },
      currentInnings: 1,
      battingTeam: 'teamA',
      score: 0,
      wickets: 0,
      legalBalls: 0,
      lastSeq: 0,
      simulatorStatus: 'stopped',
      simulatorIntervalMs: 3000,
      roster: {
        teamA: ['Phil Salt', 'Ben Duckett', 'Joe Root', 'Harry Brook', 'Jos Buttler', 'Liam Livingstone', 'Moeen Ali', 'Chris Woakes', 'Jofra Archer', 'Adil Rashid', 'Mark Wood'],
        teamB: ['Quinton de Kock', 'Temba Bavuma', 'Rassie van der Dussen', 'Aiden Markram', 'Heinrich Klaasen', 'David Miller', 'Marco Jansen', 'Keshav Maharaj', 'Kagiso Rabada', 'Anrich Nortje', 'Lungi Ngidi'],
        bowlersA: ['Jofra Archer', 'Chris Woakes', 'Mark Wood', 'Adil Rashid'],
        bowlersB: ['Kagiso Rabada', 'Marco Jansen', 'Anrich Nortje', 'Keshav Maharaj'],
      },
      currentPlayers: {
        striker: 'Phil Salt',
        nonStriker: 'Ben Duckett',
        bowler: 'Kagiso Rabada',
        nextBatterIndex: 2,
      },
      battingStats: [],
      bowlingStats: [],
      fallOfWickets: [],
    },
    {
      _id: 'mi-csk-t20',
      name: 'Mumbai Indians vs Chennai Super Kings',
      format: 'T20',
      venue: 'Wankhede Stadium, Mumbai',
      scheduledAt: new Date(now + 1000 * 60 * 60 * 24),
      maxOvers: 20,
      status: 'upcoming',
      teamA: { name: 'Mumbai Indians', shortName: 'MI', score: 0, wickets: 0, legalBalls: 0 },
      teamB: { name: 'Chennai Super Kings', shortName: 'CSK', score: 0, wickets: 0, legalBalls: 0 },
      currentInnings: 1,
      battingTeam: 'teamA',
      score: 0,
      wickets: 0,
      legalBalls: 0,
      lastSeq: 0,
      simulatorStatus: 'stopped',
      simulatorIntervalMs: 3000,
      roster: {
        teamA: ['Rohit Sharma', 'Ishan Kishan', 'Suryakumar Yadav', 'Tilak Varma', 'Hardik Pandya', 'Tim David', 'Mohammad Nabi', 'Gerald Coetzee', 'Jasprit Bumrah', 'Piyush Chawla', 'Akash Madhwal'],
        teamB: ['Ruturaj Gaikwad', 'Rachin Ravindra', 'Ajinkya Rahane', 'Shivam Dube', 'Daryl Mitchell', 'Ravindra Jadeja', 'MS Dhoni', 'Deepak Chahar', 'Tushar Deshpande', 'Matheesha Pathirana', 'Mustafizur Rahman'],
        bowlersA: ['Jasprit Bumrah', 'Hardik Pandya', 'Gerald Coetzee', 'Piyush Chawla'],
        bowlersB: ['Deepak Chahar', 'Matheesha Pathirana', 'Ravindra Jadeja', 'Mustafizur Rahman'],
      },
      currentPlayers: {
        striker: 'Rohit Sharma',
        nonStriker: 'Ishan Kishan',
        bowler: 'Deepak Chahar',
        nextBatterIndex: 2,
      },
      battingStats: [],
      bowlingStats: [],
      fallOfWickets: [],
    },
  ];
}

async function seedDatabase({ silent = false } = {}) {
  // 1. Ensure Admin user exists (controlled server-side seed)
  let admin = await User.findOne({ email: env.ADMIN_EMAIL });
  if (!admin) {
    const passwordHash = await bcrypt.hash(env.ADMIN_PASSWORD, 12);
    admin = await User.create({
      name: env.ADMIN_NAME,
      email: env.ADMIN_EMAIL,
      passwordHash,
      role: 'admin',
    });
    if (!silent) console.log(`[Seed] Created admin account: ${admin.email}`);
  } else if (!silent) {
    console.log(`[Seed] Admin account already exists: ${admin.email}`);
  }

  // 2. Ensure required 'demo' match exists
  const demoMatch = await Match.findById('demo');
  if (!demoMatch) {
    await Match.create(buildDemoMatchDoc());
    if (!silent) console.log('[Seed] Created demo match with _id="demo"');
  } else if (!silent) {
    console.log(`[Seed] Demo match exists (score=${demoMatch.score}/${demoMatch.wickets}, seq=${demoMatch.lastSeq})`);
  }

  // 3. Ensure additional upcoming fixture matches exist for dashboard/admin UI
  for (const m of buildAdditionalMatches()) {
    const exists = await Match.findById(m._id);
    if (!exists) {
      await Match.create(m);
      if (!silent) console.log(`[Seed] Created fixture match: ${m._id}`);
    }
  }
}

if (require.main === module) {
  (async () => {
    try {
      await connectDB();
      await seedDatabase();
      await disconnectDB();
      process.exit(0);
    } catch (err) {
      console.error('[Seed] Failed:', err);
      process.exit(1);
    }
  })();
}

module.exports = {
  seedDatabase,
  buildDemoMatchDoc,
  DEMO_ROSTERS,
};
