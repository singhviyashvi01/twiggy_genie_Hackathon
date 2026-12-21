import { Schema, model, type InferSchemaType } from 'mongoose';

const dishSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, immutable: true },
    restaurant_id: { type: String, required: true, immutable: true, index: true },
    name: { type: String, required: true, immutable: true },
    veg_type: { type: String, enum: ['veg', 'egg', 'nonveg'], required: true, immutable: true },
    jain_friendly: { type: Boolean, required: true, immutable: true },
    spice_level: { type: Number, required: true, min: 0, max: 5, immutable: true },
    allergens: { type: [String], default: [], immutable: true },
    price: { type: Number, required: true, min: 0, immutable: true },
    prep_minutes: { type: Number, required: true, min: 0, immutable: true },
    rating: { type: Number, required: true, min: 0, max: 5, immutable: true },
  },
  { timestamps: false, versionKey: false },
);

dishSchema.index({ restaurant_id: 1, price: 1, rating: -1 });
dishSchema.index({ restaurant_id: 1, veg_type: 1, jain_friendly: 1 });
dishSchema.index({ allergens: 1 });

export type DishDocument = InferSchemaType<typeof dishSchema> & { _id: { toString(): string } };
export const Dish = model('Dish', dishSchema);

