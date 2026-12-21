import { Schema, model, type InferSchemaType } from 'mongoose';

const cartItemSchema = new Schema(
  {
    dishId: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1, max: 99 },
    unitPrice: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const cartSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
    restaurantId: { type: String, required: true },
    items: { type: [cartItemSchema], required: true, default: [] },
    subtotal: { type: Number, required: true, min: 0, default: 0 },
    updatedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false },
);

cartSchema.index({ userId: 1 }, { unique: true });

export type CartDocument = InferSchemaType<typeof cartSchema> & { _id: { toString(): string } };
export const Cart = model('Cart', cartSchema);
