import { Schema, model, type InferSchemaType } from 'mongoose';

const memberSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    diet: { type: String, required: true },
    allergens: { type: [String], default: [] },
    city: { type: String, required: true },
    defaultBudget: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const itemSchema = new Schema(
  {
    itemId: { type: String, required: true, immutable: true },
    dishId: { type: String, required: true, immutable: true },
    quantity: { type: Number, required: true, min: 1, max: 99 },
    unitPrice: { type: Number, required: true, min: 0 },
    addedByUserId: { type: Schema.Types.ObjectId, required: true, ref: 'User', immutable: true },
    addedByName: { type: String, required: true, trim: true, maxlength: 100, immutable: true },
  },
  { _id: false },
);

const groupOrderSchema = new Schema(
  {
    tokenHash: { type: String, required: true, unique: true, immutable: true },
    ownerId: { type: Schema.Types.ObjectId, required: true, ref: 'User', immutable: true },
    restaurantId: { type: String, default: null },
    members: { type: [memberSchema], required: true, default: [] },
    items: { type: [itemSchema], required: true, default: [] },
    status: { type: String, enum: ['ACTIVE', 'CHECKED_OUT'], required: true, default: 'ACTIVE' },
  },
  { timestamps: true, versionKey: false },
);

groupOrderSchema.index({ ownerId: 1, createdAt: -1 });

export type GroupOrderDocument = InferSchemaType<typeof groupOrderSchema> & { _id: { toString(): string }; save: () => Promise<GroupOrderDocument> };
export const GroupOrder = model('GroupOrder', groupOrderSchema);
