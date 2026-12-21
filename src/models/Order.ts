import { Schema, model, type InferSchemaType } from 'mongoose';

export const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

const orderItemSchema = new Schema(
  {
    dishId: { type: String, required: true, immutable: true },
    name: { type: String, required: true, immutable: true },
    quantity: { type: Number, required: true, min: 1, immutable: true },
    unitPrice: { type: Number, required: true, min: 0, immutable: true },
    lineTotal: { type: Number, required: true, min: 0, immutable: true },
    vegType: { type: String, required: true, immutable: true },
    jainFriendly: { type: Boolean, required: true, immutable: true },
    allergens: { type: [String], required: true, immutable: true },
    prepMinutes: { type: Number, required: true, min: 0, immutable: true },
  },
  { _id: false },
);

const statusHistorySchema = new Schema(
  {
    status: { type: String, enum: ORDER_STATUSES, required: true, immutable: true },
    at: { type: Date, required: true, immutable: true },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    orderId: { type: String, required: true, unique: true, immutable: true },
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User', index: true, immutable: true },
    restaurantId: { type: String, required: true, immutable: true },
    restaurantSnapshot: { type: Schema.Types.Mixed, required: true, immutable: true },
    items: { type: [orderItemSchema], required: true, immutable: true },
    subtotal: { type: Number, required: true, min: 0, immutable: true },
    deliveryFee: { type: Number, required: true, min: 0, immutable: true },
    total: { type: Number, required: true, min: 0, immutable: true },
    etaMinutes: { type: Number, required: true, min: 0, immutable: true },
    deliveryAddressSnapshot: { type: Schema.Types.Mixed, required: true, immutable: true },
    status: { type: String, enum: ORDER_STATUSES, required: true },
    statusHistory: { type: [statusHistorySchema], required: true },
  },
  { timestamps: true, versionKey: false },
);

orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ orderId: 1, userId: 1 });

export type OrderDocument = InferSchemaType<typeof orderSchema> & { _id: { toString(): string } };
export const Order = model('Order', orderSchema);

