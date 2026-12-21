const mongoose = require('mongoose');

const chatSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      ref: 'Match',
      required: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    userName: {
      type: String,
      required: true,
      trim: true,
    },
    text: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 200,
    },
    moderationStatus: {
      type: String,
      enum: ['approved'],
      default: 'approved',
      required: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        ret.id = String(ret._id);
        delete ret.__v;
        return ret;
      },
    },
  }
);

chatSchema.index({ matchId: 1, createdAt: -1 });
chatSchema.index({ matchId: 1, userId: 1, createdAt: -1 });

module.exports = mongoose.model('Chat', chatSchema);
