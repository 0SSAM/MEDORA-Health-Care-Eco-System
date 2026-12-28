ALTER TABLE `healthcare_encounters` ADD `appointmentId` int;--> statement-breakpoint
CREATE UNIQUE INDEX `healthcare_encounters_appointment_idx` ON `healthcare_encounters` (`appointmentId`);--> statement-breakpoint
ALTER TABLE `healthcare_clinical_orders` ADD `resultedByUserId` int;--> statement-breakpoint
ALTER TABLE `healthcare_clinical_orders` ADD `resultedAt` timestamp;
