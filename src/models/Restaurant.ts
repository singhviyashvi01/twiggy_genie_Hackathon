import { Schema, model, type InferSchemaType } from 'mongoose';

const restaurantSchema = new Schema(
  {
    id: { type: String, required: true, unique: true, immutable: true },
    name: { type: String, required: true, immutable: true },
    city: { type: String, required: true, immutable: true },
    cuisine: { type: String, required: true, immutable: true },
    description: { type: String, required: true, immutable: true },
    lat: { type: Number, required: true, min: -90, max: 90, immutable: true },
    lng: { type: Number, required: true, min: -180, max: 180, immutable: true },
    rating: { type: Number, required: true, min: 0, max: 5, immutable: true },
    open_hours: { type: String, required: true, immutable: true },
    is_open: { type: Boolean, required: true, immutable: true },
    price_band: { type: Number, required: true, min: 1, max: 4, immutable: true },
  },
  { timestamps: false, versionKey: false },
);

restaurantSchema.index({ city: 1, is_open: 1, rating: -1 });
restaurantSchema.index({ cuisine: 1 });

export type RestaurantDocument = InferSchemaType<typeof restaurantSchema> & { _id: { toString(): string } };
export const Restaurant = model('Restaurant', restaurantSchema);

