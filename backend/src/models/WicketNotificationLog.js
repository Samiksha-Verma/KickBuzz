const mongoose = require('mongoose');

/**
 * Durable MongoDB-backed deduplication record for wicket push notifications.
 * Unique (matchId, seq) survives backend restarts, works across multiple instances
 * (including Redis G1 deployments), and stays strictly monotonic across demo cycles.
 */
const wicketNotificationLogSchema = new mongoose.Schema(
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
    },
    seq: {
      type: Number,
      required: true,
      min: 1,
    },
    status: {
      type: String,
      enum: ['sending', 'completed', 'failed'],
      default: 'sending',
      required: true,
    },
    sentCount: {
      type: Number,
      default: 0,
    },
    failedCount: {
      type: Number,
      default: 0,
    },
    expiredRemoved: {
      type: Number,
      default: 0,
    },
    completedAt: {
      type: Date,
      default: null,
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

wicketNotificationLogSchema.index({ matchId: 1, seq: 1 }, { unique: true });

module.exports = mongoose.model('WicketNotificationLog', wicketNotificationLogSchema);
