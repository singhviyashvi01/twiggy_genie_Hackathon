import { Schema, model, type InferSchemaType } from 'mongoose';
import { DIETS, FOOD_PREFERENCES, SUPPORTED_CITIES } from '../types/domain';

const addressSchema = new Schema(
  {
    label: { type: String, trim: true, maxlength: 80 },
    line1: { type: String, trim: true, maxlength: 240 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    lat: { type: Number, min: -90, max: 90 },
    lng: { type: Number, min: -180, max: 180 },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 320 },
    passwordHash: { type: String, required: true, select: false },
    name: { type: String, trim: true, maxlength: 100 },
    city: { type: String, enum: SUPPORTED_CITIES, required: true, trim: true },
    diet: { type: String, enum: DIETS, required: true },
    allergens: { type: [String], default: [] },
    foodPreferences: { type: [String], enum: FOOD_PREFERENCES, default: [] },
    defaultBudget: { type: Number, required: true, min: 0, max: 1_000_000 },
    address: { type: addressSchema, default: null },
  },
  { timestamps: true, versionKey: false },
);

userSchema.index({ city: 1 });
userSchema.index({ diet: 1 });

export type UserDocument = InferSchemaType<typeof userSchema> & { _id: { toString(): string } };
export const User = model('User', userSchema);
