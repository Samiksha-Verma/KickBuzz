const mongoose = require('mongoose');

const commentarySchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      ref: 'Match',
      required: true,
    },
    seq: {
      type: Number,
      required: true,
      min: 1,
    },
    text: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['pending', 'completed', 'failed'],
      default: 'pending',
      required: true,
    },
    source: {
      type: String,
      enum: ['gemini', 'fallback'],
      default: 'gemini',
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

commentarySchema.index({ matchId: 1, seq: 1 }, { unique: true });

module.exports = mongoose.model('Commentary', commentarySchema);
