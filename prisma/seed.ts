import { PrismaClient, Role } from "@prisma/client";
import * as bcrypt from "bcrypt";
import { faker } from "@faker-js/faker";

const prisma = new PrismaClient();

async function main() {
    // admin default
    const adminPassword = await bcrypt.hash("admin123", 10);
    await prisma.users.create({
        data: {
            username: "admin",
            name: "Super Admin",
            password_hash: adminPassword,
            role: Role.admin, // ✅ pakai enum, bukan string
        },
    });

    // generate 5000 dummy users
    const users = [];
    for (let i = 0; i < 5000; i++) {
        const password = await bcrypt.hash("password123", 10);
        users.push({
            username: `user${i}`,
            name: faker.person.fullName(),
            password_hash: password,
            role: Role.user, // ✅ enum
        });
    }

    // batch insert
    for (let i = 0; i < users.length; i += 500) {
        await prisma.users.createMany({
            data: users.slice(i, i + 500),
        });
    }

    console.log("✅ Seeding completed");
}

main()
    .catch((e) => {
        console.error(e);
        process.exit(1);
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
