const mongoose = require('mongoose');

const teamStateSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    shortName: { type: String, required: true, trim: true, uppercase: true, maxlength: 5 },
    score: { type: Number, default: 0, min: 0 },
    wickets: { type: Number, default: 0, min: 0, max: 10 },
    legalBalls: {
      type: Number,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'legalBalls must be an integer',
      },
    },
  },
  { _id: false }
);

const batterStatSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    runs: { type: Number, default: 0 },
    balls: { type: Number, default: 0 },
    fours: { type: Number, default: 0 },
    sixes: { type: Number, default: 0 },
    isOut: { type: Boolean, default: false },
    dismissalText: { type: String, default: 'not out' },
    innings: { type: Number, default: 1 },
  },
  { _id: false }
);

const bowlerStatSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    legalBalls: { type: Number, default: 0 },
    maidens: { type: Number, default: 0 },
    runsConceded: { type: Number, default: 0 },
    wickets: { type: Number, default: 0 },
    innings: { type: Number, default: 1 },
  },
  { _id: false }
);

const matchSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      required: true,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    format: {
      type: String,
      enum: ['T20I', 'ODI', 'Test', 'T20'],
      default: 'T20I',
    },
    venue: {
      type: String,
      default: 'Melbourne Cricket Ground',
      trim: true,
    },
    scheduledAt: {
      type: Date,
      default: Date.now,
    },
    autoStart: {
      type: Boolean,
      default: true,
    },
    autoResetOnComplete: {
      type: Boolean,
      default: false,
    },
    currentCycle: {
      type: Number,
      default: 1,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'currentCycle must be an integer',
      },
    },
    completedCycles: {
      type: [
        new mongoose.Schema(
          {
            cycle: Number,
            teamA: {
              name: String,
              shortName: String,
              score: Number,
              wickets: Number,
              legalBalls: Number,
            },
            teamB: {
              name: String,
              shortName: String,
              score: Number,
              wickets: Number,
              legalBalls: Number,
            },
            resultText: String,
            endSeq: Number,
            completedAt: Date,
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    maxOvers: {
      type: Number,
      default: 20,
      min: 1,
      max: 50,
    },
    teamA: {
      type: teamStateSchema,
      required: true,
    },
    teamB: {
      type: teamStateSchema,
      required: true,
    },
    status: {
      type: String,
      enum: ['upcoming', 'live', 'completed'],
      default: 'live',
      required: true,
    },
    currentInnings: {
      type: Number,
      default: 1,
      min: 1,
      max: 2,
      required: true,
    },
    battingTeam: {
      type: String,
      enum: ['teamA', 'teamB'],
      default: 'teamA',
    },
    score: {
      type: Number,
      default: 0,
      min: 0,
      required: true,
    },
    wickets: {
      type: Number,
      default: 0,
      min: 0,
      max: 10,
      required: true,
    },
    legalBalls: {
      type: Number,
      default: 0,
      min: 0,
      required: true,
      validate: {
        validator: Number.isInteger,
        message: 'legalBalls must be an integer',
      },
    },
    target: {
      type: Number,
      default: null,
    },
    resultText: {
      type: String,
      default: null,
    },
    lastSeq: {
      type: Number,
      default: 0,
      min: 0,
      required: true,
      validate: {
        validator: Number.isInteger,
        message: 'lastSeq must be an integer',
      },
    },
    simulatorStatus: {
      type: String,
      enum: ['stopped', 'running', 'paused'],
      default: 'stopped',
      required: true,
    },
    simulatorIntervalMs: {
      type: Number,
      default: 3000,
      min: 500,
      max: 3000,
    },
    lastBallAt: {
      type: Date,
      default: null,
    },
    roster: {
      teamA: { type: [String], default: [] },
      teamB: { type: [String], default: [] },
      bowlersA: { type: [String], default: [] },
      bowlersB: { type: [String], default: [] },
    },
    currentPlayers: {
      striker: { type: String, default: '' },
      nonStriker: { type: String, default: '' },
      bowler: { type: String, default: '' },
      nextBatterIndex: { type: Number, default: 2 },
    },
    battingStats: {
      type: [batterStatSchema],
      default: [],
    },
    bowlingStats: {
      type: [bowlerStatSchema],
      default: [],
    },
    fallOfWickets: {
      type: [
        new mongoose.Schema(
          {
            innings: Number,
            wicketNumber: Number,
            score: Number,
            overs: String,
            playerOut: String,
          },
          { _id: false }
        ),
      ],
      default: [],
    },
  },
  {
    timestamps: true,
    _id: false,
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      virtuals: true,
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

matchSchema.index({ status: 1, scheduledAt: -1 });

module.exports = mongoose.model('Match', matchSchema);
