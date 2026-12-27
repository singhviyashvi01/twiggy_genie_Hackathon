import { Schema, model, type InferSchemaType } from 'mongoose';

const groupConfirmationSchema = new Schema(
  {
    confirmationHash: { type: String, required: true, unique: true, immutable: true },
    ownerId: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true, immutable: true },
    groupTokenHash: { type: String, required: true, immutable: true },
    cartHash: { type: String, required: true, immutable: true },
    cartSnapshot: { type: Schema.Types.Mixed, required: true, immutable: true },
    subtotal: { type: Number, required: true, min: 0, immutable: true },
    deliveryFee: { type: Number, required: true, min: 0, immutable: true },
    total: { type: Number, required: true, min: 0, immutable: true },
    etaMinutes: { type: Number, required: true, min: 0, immutable: true },
    expiresAt: { type: Date, required: true },
    consumedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

groupConfirmationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type GroupConfirmationDocument = InferSchemaType<typeof groupConfirmationSchema> & { _id: { toString(): string } };
export const GroupConfirmation = model('GroupConfirmation', groupConfirmationSchema);
