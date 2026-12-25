const mongoose = require('mongoose');

const highlightSchema = new mongoose.Schema(
  {
    label: { type: String, required: true },
    title: { type: String, required: true },
    text: { type: String, required: true },
    seq: { type: Number, default: null },
  },
  { _id: false }
);

const inningsSummarySchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      ref: 'Match',
      required: true,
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
    innings: {
      type: Number,
      required: true,
      min: 1,
      max: 2,
    },
    summary: {
      type: String,
      required: true,
    },
    highlights: {
      type: [highlightSchema],
      required: true,
      validate: {
        validator: (arr) => Array.isArray(arr) && arr.length === 3,
        message: 'highlights must contain exactly 3 items',
      },
    },
    source: {
      type: String,
      enum: ['gemini', 'computed'],
      default: 'computed',
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
  }
);

inningsSummarySchema.index({ matchId: 1, cycle: 1, innings: 1 }, { unique: true });

module.exports = mongoose.model('InningsSummary', inningsSummarySchema);
