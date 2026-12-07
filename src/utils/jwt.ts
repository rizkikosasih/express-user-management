import jwt from 'jsonwebtoken';
import { TokenPayload } from '../types/auth.type';

const JWT_SECRET = process.env.JWT_SECRET || 'secret';
const ACCESS_TOKEN_EXP = '60m';
const REFRESH_TOKEN_EXP = 7 * 24 * 60 * 60; // detik

export const generateAccessToken = (payload: TokenPayload) => {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: ACCESS_TOKEN_EXP });
};

export const verifyAccessToken = (token: string) => {
    return jwt.verify(token, JWT_SECRET) as TokenPayload;
};

export const generateRefreshToken = () => {
    return jwt.sign({ version: Date.now() }, JWT_SECRET, { expiresIn: REFRESH_TOKEN_EXP });
};
