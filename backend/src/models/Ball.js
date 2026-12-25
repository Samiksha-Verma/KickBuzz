const mongoose = require('mongoose');

const extrasSchema = new mongoose.Schema(
  {
    wide: { type: Number, default: 0, min: 0 },
    noBall: { type: Number, default: 0, min: 0 },
    bye: { type: Number, default: 0, min: 0 },
    legBye: { type: Number, default: 0, min: 0 },
    penalty: { type: Number, default: 0, min: 0 },
    total: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const wicketSchema = new mongoose.Schema(
  {
    isWicket: { type: Boolean, default: false },
    kind: { type: String, default: null },
    playerOut: { type: String, default: null },
  },
  { _id: false }
);

const ballSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      ref: 'Match',
      required: true,
      index: true,
    },
    cycle: {
      type: Number,
      default: 1,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'cycle must be an integer',
      },
    },
    seq: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'seq must be an integer',
      },
    },
    innings: {
      type: Number,
      required: true,
      min: 1,
      max: 2,
    },
    over: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'over must be an integer',
      },
    },
    ballInOver: {
      type: Number,
      required: true,
      min: 1,
    },
    batsman: {
      type: String,
      default: 'Batter',
    },
    bowler: {
      type: String,
      default: 'Bowler',
    },
    runsOffBat: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    extras: {
      type: extrasSchema,
      required: true,
      default: () => ({}),
    },
    totalRuns: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    isLegal: {
      type: Boolean,
      required: true,
      default: true,
    },
    wicket: {
      type: wicketSchema,
      default: () => ({ isWicket: false, kind: null, playerOut: null }),
    },
    displayLabel: {
      type: String,
      default: '0',
    },
    overText: {
      type: String,
      default: '0.1',
    },
    scoreAfter: {
      type: Number,
      default: 0,
    },
    wicketsAfter: {
      type: Number,
      default: 0,
    },
    legalBallsAfter: {
      type: Number,
      default: 0,
    },
    description: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
  }
);

ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, innings: 1, over: 1, seq: 1 });

module.exports = mongoose.model('Ball', ballSchema);
