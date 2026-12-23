const mongoose = require('mongoose');

const assistantMessageSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    conversationKey: {
      type: String,
      required: true,
      trim: true,
      default: 'global',
    },
    role: {
      type: String,
      enum: ['user', 'assistant'],
      required: true,
    },
    text: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    intent: {
      type: String,
      default: 'general',
    },
    resolvedMatchIds: {
      type: [String],
      default: [],
    },
    language: {
      type: String,
      enum: ['english', 'hindi', 'hinglish'],
      default: 'english',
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

assistantMessageSchema.index({ userId: 1, conversationKey: 1, createdAt: 1 });

module.exports = mongoose.model('AssistantMessage', assistantMessageSchema);
