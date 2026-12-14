CREATE TABLE "central_meta" (
	"key" varchar(60) PRIMARY KEY NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
