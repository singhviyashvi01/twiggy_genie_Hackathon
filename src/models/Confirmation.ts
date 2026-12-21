import { Schema, model, type InferSchemaType } from 'mongoose';

const confirmationSchema = new Schema(
  {
    confirmationId: { type: String, required: true, unique: true, immutable: true },
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true, immutable: true },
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

confirmationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
confirmationSchema.index({ userId: 1, confirmationId: 1 });

export type ConfirmationDocument = InferSchemaType<typeof confirmationSchema> & { _id: { toString(): string } };
export const Confirmation = model('Confirmation', confirmationSchema);

