import mongoose, { Schema } from "mongoose";

const base = { companyId: { type: Schema.Types.ObjectId, ref: "Company", index: true, required: true } };
export const Company = mongoose.model("Company", new Schema({ name: { type: String, required: true }, createdAt: { type: Date, default: Date.now } }));
export const User = mongoose.model("User", new Schema({
  ...base, name: { type: String, required: true }, email: { type: String, required: true, lowercase: true },
  passwordHash: { type: String, required: true }, role: { type: String, enum: ["admin","manager","dispatcher","driver","customer"], required: true },
  active: { type: Boolean, default: true }
}, { timestamps: true }).index({ companyId: 1, email: 1 }, { unique: true }));
export const Vehicle = mongoose.model("Vehicle", new Schema({
  ...base, plate: { type: String, required: true }, type: { type: String, default: "Van" },
  capacityKg: { type: Number, default: 500 }, status: { type: String, enum: ["available","assigned","maintenance"], default: "available" }
}, { timestamps: true }).index({ companyId: 1, plate: 1 }, { unique: true }));
export const Shipment = mongoose.model("Shipment", new Schema({
  ...base, trackingNumber: { type: String, unique: true, index: true }, customerId: { type: Schema.Types.ObjectId, ref: "User" },
  recipient: String, recipientEmail: String, pickupAddress: String, destinationAddress: String,
  packageDescription: String, weightKg: Number, priority: { type: String, default: "normal" },
  status: { type: String, default: "created" }, driverId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  vehicleId: { type: Schema.Types.ObjectId, ref: "Vehicle", default: null },
  eta: Date, createdBy: Schema.Types.ObjectId
}, { timestamps: true }).index({ companyId: 1, status: 1 }));
export const DeliveryEvent = mongoose.model("DeliveryEvent", new Schema({
  ...base, shipmentId: { type: Schema.Types.ObjectId, ref: "Shipment", required: true },
  status: String, note: String, locationLabel: String, createdBy: Schema.Types.ObjectId,
  publicVisible: { type: Boolean, default: true }
}, { timestamps: true }).index({ companyId: 1, shipmentId: 1, createdAt: 1 }));
export const Location = mongoose.model("Location", new Schema({
  ...base, driverId: Schema.Types.ObjectId, shipmentId: Schema.Types.ObjectId,
  lat: Number, lng: Number, recordedAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 * 7 }
}));
export const Audit = mongoose.model("Audit", new Schema({ ...base, actorId: Schema.Types.ObjectId, action: String, entity: String, entityId: String, detail: String }, { timestamps: true }));
